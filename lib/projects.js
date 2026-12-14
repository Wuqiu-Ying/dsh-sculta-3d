// Project layout: <cwd>/SCULTA/<name>/{main.sculta,session.json,out/*}.
// The session cwd is the agent's working directory, never the process default.
import fs from 'node:fs/promises';
import path from 'node:path';

const BAD = /[\\/:*?"<>|\u0000-\u001f]/g;

export function safeName(raw, fallback = 'default') {
  const cleaned = String(raw ?? '')
    .replace(BAD, '')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

export async function sessionCwd(ctx, agent, signal) {
  try {
    const wd = ctx.get?.('workingDirectory');
    if (wd?.ensure && agent) return await wd.ensure(agent, signal);
    return wd?.defaultDirectory ?? process.cwd();
  } catch {
    return ctx.get?.('workingDirectory')?.defaultDirectory ?? process.cwd();
  }
}

export function projectsRoot(cwd, projectsDir = 'SCULTA') {
  return path.join(cwd, projectsDir || 'SCULTA');
}

export async function projectDir(ctx, agent, name, config = {}) {
  const cwd = await sessionCwd(ctx, agent);
  const root = projectsRoot(cwd, config.projectsDir);
  const dir = path.join(root, safeName(name));
  if (!path.resolve(dir).startsWith(path.resolve(root))) throw new Error('project name escapes SCULTA/');
  return { cwd, root, dir, name: path.basename(dir) };
}

export async function ensureProject(ctx, agent, name, config = {}) {
  const resolved = await projectDir(ctx, agent, name, config);
  await fs.mkdir(resolved.dir, { recursive: true });
  await fs.mkdir(path.join(resolved.dir, 'out'), { recursive: true });
  await markActive(resolved.root, resolved.name);
  return resolved;
}

export async function markActive(root, name) {
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, '.active'), String(name), 'utf8');
  } catch { /* best effort */ }
}

/** Trigger marker for the floating window: the client polls this file every 2 s. */
export async function markOpen(ctx, agent, config = {}) {
  const cwd = await sessionCwd(ctx, agent);
  const root = projectsRoot(cwd, config.projectsDir);
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, '.open'), String(Date.now()), 'utf8');
  return root;
}

export async function readScript(dir) {
  try {
    return await fs.readFile(path.join(dir, 'main.sculta'), 'utf8');
  } catch {
    return '';
  }
}

export async function writeScript(dir, code) {
  if (!dir) return;
  await fs.writeFile(path.join(dir, 'main.sculta'), String(code).replace(/\s+$/, '') + '\n', 'utf8');
}

export async function writeSessionSummary(dir, summary) {
  if (!dir) return;
  try {
    await fs.writeFile(path.join(dir, 'session.json'), JSON.stringify(summary, null, 2), 'utf8');
  } catch { /* best effort */ }
}

export async function writeRunLog(root, text) {
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, '.run.log'), String(text), 'utf8');
  } catch { /* best effort */ }
}

export async function listOut(dir, depth = 0) {
  const base = path.join(dir, 'out');
  const found = [];
  const walk = async (current, prefix, level) => {
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (level < depth) await walk(full, `${prefix}${entry.name}/`, level + 1);
        continue;
      }
      const info = await fs.stat(full).catch(() => null);
      found.push({ name: `${prefix}${entry.name}`, path: full, bytes: info ? info.size : 0 });
    }
  };
  await walk(base, '', 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}
