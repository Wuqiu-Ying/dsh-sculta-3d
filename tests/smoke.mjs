// End-to-end smoke test without DSH: vendored WASM -> eval -> export -> invariants.
// Usage: node tests/smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sculta-dsh-'));
const ctx = {
  get: (name) => (name === 'workingDirectory' ? { ensure: async () => root, defaultDirectory: root } : undefined),
};
const agent = {};

const { runEval, runExport } = await import('../lib/run.js');
const { freeAllSessions } = await import('../lib/sessions.js');
const { releaseEngine } = await import('../lib/engine.js');

const code = [
  'units("mm")',
  'flange = box(80, 40, 8)',
  '  | cut(cyl(10, 20))',
  '  | cut(cyl(3.2, 20), at=[(-30,-12,0), (-30,12,0), (30,-12,0), (30,12,0)])',
  '  | bevel(vertical, 2.5)',
].join('\n');

const { observation, project, files } = await runEval({
  ctx, agent, config: { projectsDir: 'SCULTA' }, code, name: 'flange', outputs: ['preview.png'],
});

assert.equal(observation.ok, true, 'eval failed');
assert.match(observation.text, /WT=ok/);
assert.match(observation.text, /NM=0/);
assert.match(observation.text, /g=5/);
assert.equal(files.length, 1);
const preview = await fs.stat(files[0].path);
assert.ok(preview.size > 1000, 'preview.png looks empty');
assert.equal(path.basename(project.dir), 'flange');

const exported = await runExport({
  ctx, agent, config: { projectsDir: 'SCULTA' }, name: 'flange', outputs: ['flange.glb', 'blueprint.svg'],
});
assert.equal(exported.files.length, 2);
for (const file of exported.files) {
  const info = await fs.stat(file.path);
  assert.ok(info.size > 200, `${file.path} looks empty`);
}

const script = await fs.readFile(path.join(project.dir, 'main.sculta'), 'utf8');
assert.match(script, /flange = box/);
const active = await fs.readFile(path.join(root, 'SCULTA', '.active'), 'utf8');
assert.equal(active.trim(), 'flange');

console.log('SMOKE OK');
console.log(observation.text.split('\n').slice(0, 2).join('\n'));
console.log(exported.files.map((f) => `${path.relative(root, f.path)} ${f.bytes} B`).join('\n'));

freeAllSessions();
releaseEngine();
await fs.rm(root, { recursive: true, force: true });
