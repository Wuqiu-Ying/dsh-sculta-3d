// Local viewer host for the floating window: serves the bundled viewer page,
// the project models, and a small CLI endpoint the page's terminal uses.
// Bound to 127.0.0.1 only; no shell, argv-only.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { vendorRoot, viewerRoot } from './paths.js';

const cliScript = path.join(vendorRoot, 'bin', 'sculta.mjs');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

const OUTPUT_CAP = 200_000;
const RUN_TIMEOUT_MS = 30_000;

let state = { root: null };
let server = null;
let starting = null;
let boundPort = 0;

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'cache-control': 'no-store', ...headers });
  res.end(body);
};

const json = (res, status, value) => send(res, status, JSON.stringify(value), { 'content-type': MIME['.json'] });

const readBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 1_000_000) req.destroy(); });
  req.on('end', () => resolve(body));
  req.on('error', reject);
});

const insideCulta = (target) => {
  if (!state.root) return false;
  const base = path.resolve(state.root, 'SCULTA');
  const resolved = path.resolve(target);
  return resolved.startsWith(base + path.sep) && /\.glb$/i.test(resolved);
};

async function listModels() {
  if (!state.root) return [];
  const base = path.join(state.root, 'SCULTA');
  const found = [];
  const walk = async (dir, prefix, depth) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 3) await walk(full, `${prefix}${entry.name}/`, depth + 1);
        continue;
      }
      if (!/\.glb$/i.test(entry.name)) continue;
      const info = await stat(full).catch(() => null);
      found.push({ name: `${prefix}${entry.name}`, url: `/model?path=${encodeURIComponent(full)}`, size: info ? info.size : 0 });
    }
  };
  await walk(base, '', 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function runCli(args, cwd) {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(process.execPath, [cliScript, ...args], { cwd: cwd || process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const finish = (code) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code, out, err }); } };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* gone */ }
      err += `\n[超时 ${RUN_TIMEOUT_MS / 1000}s]`;
      finish(-1);
    }, RUN_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out = (out + chunk).slice(-OUTPUT_CAP); });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { err = (err + chunk).slice(-OUTPUT_CAP); });
    child.on('error', (error) => { err += String(error.message); finish(-1); });
    child.on('close', (code) => finish(code ?? -1));
  });
}

function tokenize(line) {
  const args = [];
  let current = '';
  let quote = null;
  for (const ch of String(line ?? '')) {
    if (quote) { if (ch === quote) quote = null; else current += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ' ' || ch === '\t') { if (current) { args.push(current); current = ''; } continue; }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

const handler = async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/health') {
    // Cross-origin probe from the DSH page decides whether the iframe is live.
    return send(res, 200, JSON.stringify({ ok: true, port: boundPort, root: state.root }), {
      'content-type': MIME['.json'],
      'access-control-allow-origin': '*',
    });
  }

  if (pathname === '/api/root') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    try {
      const body = JSON.parse(await readBody(req));
      const root = path.resolve(String(body.root || ''));
      const info = await stat(root).catch(() => null);
      if (!info?.isDirectory()) throw new Error('root is not a directory');
      state.root = root;
      return json(res, 200, { ok: true, root });
    } catch (error) {
      return json(res, 400, { ok: false, error: String(error.message || error) });
    }
  }

  if (pathname === '/api/models') return json(res, 200, await listModels());

  if (pathname === '/api/run') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    let payload;
    try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { code: -1, out: '', err: 'bad JSON' }); }
    const args = tokenize(payload.line);
    if (!args.length) return json(res, 400, { code: -1, out: '', err: 'empty command' });
    if (args.length > 40 || args.some((a) => a.length > 512)) return json(res, 400, { code: -1, out: '', err: 'command too long' });
    return json(res, 200, await runCli(args, state.root));
  }

  if (pathname === '/model') {
    const target = url.searchParams.get('path');
    if (!target || !insideCulta(target)) return send(res, 403, 'forbidden');
    const info = await stat(target).catch(() => null);
    if (!info) return send(res, 404, 'not found');
    res.writeHead(200, { 'content-type': MIME['.glb'], 'content-length': info.size, 'cache-control': 'no-store' });
    return createReadStream(target).pipe(res);
  }

  if (pathname === '/') return send(res, 302, '', { location: '/viewer/' });

  if (pathname.startsWith('/viewer/')) {
    const rel = pathname.slice('/viewer/'.length);
    const target = path.join(viewerRoot, rel);
    if (!path.resolve(target).startsWith(viewerRoot + path.sep) && path.resolve(target) !== viewerRoot) return send(res, 403, 'forbidden');
    let info = await stat(target).catch(() => null);
    if (info?.isDirectory()) {
      const index = path.join(target, 'index.html');
      info = await stat(index).catch(() => null);
      if (!info) return send(res, 404, 'not found');
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return createReadStream(index).pipe(res);
    }
    if (!info) return send(res, 404, 'not found');
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'content-length': info.size, 'cache-control': 'no-store' });
    return createReadStream(target).pipe(res);
  }

  return send(res, 404, 'not found');
};

function listen(port, attempt = 0) {
  return new Promise((resolve, reject) => {
    const attemptServer = createServer(handler);
    attemptServer.once('error', (error) => {
      if (error.code === 'EADDRINUSE' && attempt < 6) return resolve(listen(port + 1, attempt + 1));
      reject(error);
    });
    attemptServer.listen(port, '127.0.0.1', () => resolve({ server: attemptServer, port }));
  });
}

/** Start (once) and point the viewer at one session workspace. */
export async function ensureViewerServer(root) {
  if (!starting) {
    starting = listen(12779).then(({ server: instance, port }) => {
      server = instance;
      boundPort = port;
      return port;
    }).catch((error) => {
      starting = null;
      throw error;
    });
  }
  const port = await starting;
  if (root) {
    state.root = path.resolve(root);
    await fetch(`http://127.0.0.1:${port}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: state.root }),
    }).catch(() => {});
  }
  return { port, url: `http://127.0.0.1:${port}/viewer/` };
}

export function stopViewerServer() {
  try { server?.close(); } catch { /* ignore */ }
  server = null;
  starting = null;
  boundPort = 0;
  state = { root: null };
}
