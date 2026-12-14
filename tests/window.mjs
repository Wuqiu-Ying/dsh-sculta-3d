// Exercises the floating window's local server: static viewer, model list,
// model bytes and the CLI endpoint. Usage: node tests/window.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'sculta-window-'));
const outDir = path.join(workspace, 'SCULTA', 'demo', 'out');
await fs.mkdir(outDir, { recursive: true });

// A real GLB produced by the engine, so the model endpoint serves valid bytes.
const { runEval } = await import('../lib/run.js');
const { freeAllSessions } = await import('../lib/sessions.js');
const ctx = { get: (name) => (name === 'workingDirectory' ? { ensure: async () => workspace, defaultDirectory: workspace } : undefined) };
await runEval({
  ctx, agent: {}, config: { projectsDir: 'SCULTA' },
  code: 'units("mm")\ndemo = box(20, 10, 4) | cut(cyl(2, 8))',
  name: 'demo', outputs: ['demo.glb'],
});

const { ensureViewerServer, stopViewerServer } = await import('../lib/viewer-server.js');
const viewer = await ensureViewerServer(workspace);
assert.ok(viewer.port >= 12779 && viewer.port < 12800, `unexpected port ${viewer.port}`);

const health = await (await fetch(`http://127.0.0.1:${viewer.port}/health`)).json();
assert.equal(health.ok, true);
assert.equal(health.root, path.resolve(workspace));

const page = await fetch(`http://127.0.0.1:${viewer.port}/viewer/`);
assert.equal(page.status, 200);
assert.match(await page.text(), /Sculta Viewer/);

const three = await fetch(`http://127.0.0.1:${viewer.port}/viewer/vendor/three.min.js`);
assert.equal(three.status, 200);
assert.ok((await three.arrayBuffer()).byteLength > 100_000);

const models = await (await fetch(`http://127.0.0.1:${viewer.port}/api/models`)).json();
assert.equal(models.length, 1, JSON.stringify(models));
assert.match(models[0].name, /demo\.glb$/);

const glb = await fetch(`http://127.0.0.1:${viewer.port}${models[0].url}`);
assert.equal(glb.status, 200);
const bytes = await glb.arrayBuffer();
assert.equal(Buffer.from(bytes.slice(0, 4)).toString('ascii'), 'glTF');

const denied = await fetch(`http://127.0.0.1:${viewer.port}/model?path=${encodeURIComponent('C:/Windows/win.ini')}`);
assert.equal(denied.status, 403);

const version = await (await fetch(`http://127.0.0.1:${viewer.port}/api/run`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ line: '--version' }),
})).json();
assert.equal(version.code, 0);
assert.match(version.out, /sculta 0\.4\.6/);

console.log('WINDOW OK');
console.log(`port=${viewer.port} models=${models.length} glb=${bytes.byteLength} B cli=${version.out.trim()}`);

stopViewerServer();
freeAllSessions();
await fs.rm(workspace, { recursive: true, force: true });
