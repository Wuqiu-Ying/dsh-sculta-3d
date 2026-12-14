// Engine updates: check the npm registry, ask before installing, download and
// verify the tarball, swap the vendored runtime atomically, keep the old one on
// any failure. Network problems never break the plugin: the current engine stays.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { vendorRoot, packageRoot } from './paths.js';
import { releaseEngine } from './engine.js';
import { freeAllSessions } from './sessions.js';

const CACHE_FILE = process.env.SCULTA_UPDATE_CACHE
  ? path.resolve(process.env.SCULTA_UPDATE_CACHE)
  : path.join(packageRoot, '.update-cache.json');
const DEFAULT_REGISTRY = process.env.SCULTA_UPDATE_REGISTRY
  || 'https://registry.npmjs.org/sculta-3d/latest';
const REQUIRED = ['package.json', 'wasm/sculta.wasm', 'lib/index.mjs', 'bin/sculta.mjs'];

let state = {
  checkedAt: 0,
  latest: '',
  error: '',
  dismissed: '',
};

// ---------------------------------------------------------------- helpers

export async function currentVersion() {
  try {
    const raw = await fs.readFile(path.join(vendorRoot, 'package.json'), 'utf8');
    return JSON.parse(raw).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const parseVersion = (value) => String(value || '')
  .split(/[.+-]/)
  .slice(0, 3)
  .map((part) => Number.parseInt(part, 10) || 0);

export function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

async function readCache() {
  try {
    const raw = await fs.readFile(CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    state = { ...state, ...parsed };
  } catch { /* no cache yet */ }
}

async function writeCache() {
  try {
    await fs.writeFile(CACHE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch { /* best effort */ }
}

async function fetchWithTimeout(url, { timeoutMs = 6000, as = 'json' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: as === 'json' ? 'application/json' : '*/*', 'user-agent': 'dsh-sculta-3d' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    return as === 'json' ? await response.json() : Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- check

/** Returns { current, latest, available, error, checkedAt }. Never throws. */
export async function check({ force = false, hours = 24, timeoutMs = 6000 } = {}) {
  await readCache();
  const current = await currentVersion();
  const fresh = Date.now() - Number(state.checkedAt || 0) < hours * 3600_000;
  if (!force && fresh) {
    return { current, latest: state.latest || current, available: isNewer(state.latest, current), error: state.error || '', checkedAt: state.checkedAt };
  }
  try {
    const meta = await fetchWithTimeout(DEFAULT_REGISTRY, { timeoutMs });
    const latest = String(meta.version || '');
    if (!latest) throw new Error('registry response has no version');
    state = {
      ...state,
      checkedAt: Date.now(),
      latest,
      error: '',
      tarball: meta.dist?.tarball || '',
      integrity: meta.dist?.integrity || '',
    };
    await writeCache();
    return { current, latest, available: isNewer(latest, current), error: '', checkedAt: state.checkedAt };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    state = { ...state, checkedAt: Date.now(), error: message };
    await writeCache();
    return { current, latest: current, available: false, error: message, checkedAt: state.checkedAt };
  }
}

/** Leave a one-line notice in tool results while an update is pending. */
export async function updateNotice() {
  await readCache();
  if (!state.latest || state.error) return '';
  const current = await currentVersion();
  if (!isNewer(state.latest, current)) return '';
  if (state.dismissed === state.latest) return '';
  return `update: sculta engine ${current} → ${state.latest} is available. Ask the user before installing (sculta_update action=apply), or dismiss it (action=dismiss).`;
}

export async function dismiss() {
  await readCache();
  state.dismissed = state.latest || '';
  await writeCache();
  return state.dismissed;
}

/** Called at activation: a stale cache triggers one background check. */
export async function autoCheck({ hours = 24 } = {}) {
  await readCache();
  if (Date.now() - Number(state.checkedAt || 0) < hours * 3600_000) return state;
  return check({ hours });
}

// ---------------------------------------------------------------- tarball

function readTar(buffer) {
  const files = [];
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim(), 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    offset += 512;
    if (type === '0' || type === '\0') {
      files.push({ name: prefix ? `${prefix}/${name}` : name, data: buffer.subarray(offset, offset + size) });
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

function verifyIntegrity(buffer, integrity) {
  if (!integrity || !integrity.includes('-')) return;
  const [algorithm, expected] = integrity.split('-');
  const digest = crypto.createHash(algorithm === 'sha1' ? 'sha1' : 'sha512').update(buffer).digest('base64');
  if (digest !== expected) throw new Error('tarball integrity mismatch');
}

async function extract(buffer, target) {
  const tar = zlib.gunzipSync(buffer);
  const files = readTar(tar);
  const written = [];
  for (const file of files) {
    if (!file.name.startsWith('package/')) continue;
    const rel = file.name.slice('package/'.length);
    if (!rel || rel.includes('..')) continue;
    const dest = path.join(target, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, file.data);
    written.push(rel);
  }
  for (const required of REQUIRED) {
    if (!written.includes(required)) throw new Error(`tarball is missing ${required}`);
  }
  return written;
}

/** Download and install the pending version. Returns { version, previous }. */
export async function apply({ timeoutMs = 60_000 } = {}) {
  const current = await currentVersion();
  const info = await check({ force: true });
  if (info.error) throw new Error(`cannot check for updates: ${info.error}`);
  if (!info.available) return { version: current, previous: current, changed: false };

  const meta = state;
  const tarballUrl = meta.tarball || `https://registry.npmjs.org/sculta-3d/-/sculta-3d-${info.latest}.tgz`;
  const buffer = await fetchWithTimeout(tarballUrl, { timeoutMs, as: 'buffer' });
  verifyIntegrity(buffer, meta.integrity);

  const stamp = Date.now();
  const staging = `${vendorRoot}.new-${stamp}`;
  const backup = `${vendorRoot}.bak-${stamp}`;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { recursive: true });
  try {
    await extract(buffer, staging);
    freeAllSessions();
    releaseEngine();
    await fs.rename(vendorRoot, backup);
    try {
      await fs.rename(staging, vendorRoot);
    } catch (error) {
      await fs.rename(backup, vendorRoot);
      throw error;
    }
    await fs.rm(backup, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw new Error(`update failed, kept sculta ${current}: ${error.message}`);
  }

  const version = await currentVersion();
  state = { ...state, checkedAt: Date.now(), latest: version, error: '', dismissed: '' };
  await writeCache();
  return { version, previous: current, changed: true };
}

export async function status() {
  await readCache();
  return {
    current: await currentVersion(),
    latest: state.latest || '',
    error: state.error || '',
    checkedAt: state.checkedAt || 0,
    dismissed: state.dismissed || '',
  };
}
