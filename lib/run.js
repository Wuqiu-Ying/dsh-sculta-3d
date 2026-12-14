// The single execution path shared by the tools and the /scu3d window.
import fs from 'node:fs/promises';
import path from 'node:path';
import { sessionFor } from './sessions.js';
import { ensureProject, projectDir, readScript, writeScript, writeSessionSummary, listOut } from './projects.js';

export const EXPORT_FORMATS = new Set(['glb', 'stl', 'obj', '3mf', 'step', 'svg', 'png']);
export const PREVIEWABLE = new Set(['glb', 'png', 'svg']);

export function formatOf(file) {
  const match = /\.([a-z0-9]+)$/i.exec(String(file || ''));
  return match ? match[1].toLowerCase() : '';
}

const normalizeFormat = (format) => (format === 'stp' ? 'step' : format === 'gltf' ? 'glb' : format);

async function bytesFor(session, format, { scene, view, size }) {
  if (format === 'png') {
    return scene
      ? session.exportScenePngBytes(size || 512, view)
      : session.exportViewPngBytes({ size: size || 512, view });
  }
  if (format === 'svg') {
    return scene ? session.exportSceneSvg() : session.exportBytes('svg');
  }
  return scene ? session.exportSceneBytes(format) : session.exportBytes(format, { size, view });
}

export async function exportFiles({ session, dir, outputs, scene = false, view, size }) {
  const outDir = path.join(dir, 'out');
  await fs.mkdir(outDir, { recursive: true });
  const files = [];
  for (const entry of outputs) {
    const format = normalizeFormat(formatOf(entry));
    if (!EXPORT_FORMATS.has(format)) throw new Error(`unsupported export format: ${entry}`);
    const bytes = await bytesFor(session, format, { scene, view, size });
    const stem = path.basename(String(entry)).replace(/\.[^.]+$/, '') || path.basename(dir);
    const file = path.join(outDir, `${stem}.${format}`);
    await fs.writeFile(file, typeof bytes === 'string' ? bytes : Buffer.from(bytes));
    files.push({
      path: file,
      format,
      bytes: typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length,
      previewable: PREVIEWABLE.has(format),
    });
  }
  return files;
}

/**
 * Evaluate code for one agent. Strict by default; a failed strict check rolls
 * back in the engine and writes nothing.
 */
export async function runEval({
  ctx, agent, config = {}, code, name = 'default',
  strict = true, unit, scene = false, outputs = [], view, size,
}) {
  const project = await ensureProject(ctx, agent, name, config);
  const session = await sessionFor(agent);

  // A fresh session replays the saved script so the scene survives restarts.
  if (!session.syncStatus().parts) {
    const saved = await readScript(project.dir);
    if (saved && saved.trim() && saved.trim() !== String(code).trim()) {
      try { session.eval(saved, { strict: false }); } catch { /* stale script, ignore */ }
    }
  }

  const observation = session.eval(code, { strict, unit });
  let files = [];
  if (observation.ok) {
    await writeScript(project.dir, code);
    await writeSessionSummary(project.dir, {
      rev: session.syncStatus().rev,
      parts: session.syncStatus().parts,
      at: new Date().toISOString(),
      strict,
      unit: unit || null,
    });
    if (outputs.length) files = await exportFiles({ session, dir: project.dir, outputs, scene, view, size });
  }
  return { observation, project, session, files };
}

export async function runExport({ ctx, agent, config = {}, name = 'default', outputs, scene = false, view, size }) {
  const project = await ensureProject(ctx, agent, name, config);
  const session = await sessionFor(agent);
  const files = await exportFiles({ session, dir: project.dir, outputs, scene, view, size });
  return { project, session, files };
}

export async function runInspect({ ctx, agent, config = {}, part, lint = false }) {
  const project = await projectDir(ctx, agent, 'default', config);
  const session = await sessionFor(agent);
  if (lint) {
    const report = session.lint();
    return { text: report.text || JSON.stringify(report, null, 2), project };
  }
  if (part) return { text: session.inspectPart(part), project };
  const observation = session.inspect();
  return { text: observation.text, project };
}

export async function runTx({ agent, action, tag }) {
  const session = await sessionFor(agent);
  return session.tx(action, tag);
}

export async function artifactsFor(ctx, agent, config = {}, name = 'default') {
  const project = await projectDir(ctx, agent, name, config);
  return listOut(project.dir, 1);
}
