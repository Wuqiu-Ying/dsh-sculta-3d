// Exercises the /scu3d command handler without DSH (the console window calls it).
// Usage: node tests/commands.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sculta-cmd-'));
const ctx = {
  get: (name) => (name === 'workingDirectory' ? { ensure: async () => root, defaultDirectory: root } : undefined),
  logger: { warn() {} },
};
const agent = {};

const { createHandler } = await import('../lib/commands.js');
const { freeAllSessions } = await import('../lib/sessions.js');
const { stopViewerServer } = await import('../lib/viewer-server.js');
const settings = () => ({ projectsDir: 'SCULTA', defaultUnit: 'm', timeoutMs: 30000 });
const handler = createHandler(ctx, settings);

// 1. no args: only opens the window (writes the marker)
const opened = await handler({ agent, rawInput: '' });
assert.equal(opened.kind, 'success');
const stamp = Number((await fs.readFile(path.join(root, 'SCULTA', '.open'), 'utf8')).trim());
assert.ok(Date.now() - stamp < 5000, '.open marker is stale');

// 2. eval a file: executes, writes .run.log and the exported file
await fs.writeFile(path.join(root, 'part.sculta'), 'units("mm")\npart = box(20, 10, 4) | cut(cyl(2, 8))\n');
const evaluated = await handler({ agent, rawInput: 'eval part.sculta --out part.glb --render part.png' });
assert.equal(evaluated.kind, 'success', evaluated.text);
assert.match(evaluated.text, /OK/);
const log = await fs.readFile(path.join(root, 'SCULTA', '.run.log'), 'utf8');
assert.match(log, /WT=ok/);
const active = (await fs.readFile(path.join(root, 'SCULTA', '.active'), 'utf8')).trim();
assert.equal(active, 'part');
const glb = await fs.stat(path.join(root, 'SCULTA', 'part', 'out', 'part.glb'));
assert.ok(glb.size > 200, 'glb looks empty');

// 3. export the active project
const exported = await handler({ agent, rawInput: 'export bracket.svg' });
assert.equal(exported.kind, 'success', exported.text);

// 4. language reference goes to .run.log instead of the chat
const spec = await handler({ agent, rawInput: 'spec' });
assert.equal(spec.kind, 'success');
assert.match(await fs.readFile(path.join(root, 'SCULTA', '.run.log'), 'utf8'), /Sculta-Pipe/);

// 5. viewer switch
const served = await handler({ agent, rawInput: 'serve' });
assert.equal(served.kind, 'success');
assert.match(served.text, /3D 预览已就绪/);
const port = (await fs.readFile(path.join(root, 'SCULTA', '.viewer-port'), 'utf8')).trim();
assert.match(port, /^127\d\d$/);
const stopped = await handler({ agent, rawInput: 'serve off' });
assert.equal(stopped.kind, 'success');
assert.match(stopped.text, /已关闭/);
const gone = await fs.readFile(path.join(root, 'SCULTA', '.viewer-port'), 'utf8').catch(() => '');
assert.equal(gone, '');

// 6. help + unknown command
assert.match((await handler({ agent, rawInput: 'help' })).text, /eval <file/);
assert.equal((await handler({ agent, rawInput: 'nope' })).kind, 'error');

console.log('COMMANDS OK');
console.log(evaluated.text);
freeAllSessions();
stopViewerServer();
await fs.rm(root, { recursive: true, force: true });
