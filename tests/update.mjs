// Engine update flow against a fake registry: check -> apply -> verify swap,
// then a failing registry must leave the installed version untouched.
// Usage: node tests/update.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sculta-update-'));
const vendorCopy = path.join(root, 'vendor', 'sculta-3d');
const source = path.resolve(import.meta.dirname, '..', 'vendor', 'sculta-3d');
await fs.cp(source, vendorCopy, { recursive: true });

// --- minimal ustar writer -------------------------------------------------
function tarEntry(name, data) {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 99), 0, 'utf8');
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  header.write('00000000000\0', 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad]);
}

const version = '0.5.0';
const pkg = JSON.parse(await fs.readFile(path.join(vendorCopy, 'package.json'), 'utf8'));
pkg.version = version;
const files = [
  ['package/package.json', Buffer.from(JSON.stringify(pkg, null, 2))],
  ['package/wasm/sculta.wasm', await fs.readFile(path.join(vendorCopy, 'wasm', 'sculta.wasm'))],
  ['package/lib/index.mjs', await fs.readFile(path.join(vendorCopy, 'lib', 'index.mjs'))],
  ['package/lib/edge.mjs', await fs.readFile(path.join(vendorCopy, 'lib', 'edge.mjs'))],
  ['package/bin/sculta.mjs', await fs.readFile(path.join(vendorCopy, 'bin', 'sculta.mjs'))],
];
const tarball = zlib.gzipSync(Buffer.concat([...files.map(([name, data]) => tarEntry(name, data)), Buffer.alloc(1024)]));
const integrity = 'sha512-' + crypto.createHash('sha512').update(tarball).digest('base64');

// --- fake registry --------------------------------------------------------
let tarballPath = '/sculta-3d-0.5.0.tgz';
const server = http.createServer((req, res) => {
  if (req.url === '/latest') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      version,
      dist: { tarball: `http://127.0.0.1:${server.address().port}${tarballPath}`, integrity },
    }));
    return;
  }
  if (req.url === tarballPath) {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(tarball);
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

process.env.SCULTA_VENDOR_ROOT = vendorCopy;
process.env.SCULTA_UPDATE_REGISTRY = `http://127.0.0.1:${port}/latest`;
process.env.SCULTA_UPDATE_CACHE = path.join(root, 'cache.json');

const updater = await import('../lib/updater.js');

assert.equal(await updater.currentVersion(), '0.4.6');

const first = await updater.check({ force: true });
assert.equal(first.latest, '0.5.0', JSON.stringify(first));
assert.equal(first.available, true);
assert.match(await updater.updateNotice(), /0\.4\.6 → 0\.5\.0/);

const applied = await updater.apply();
assert.equal(applied.changed, true);
assert.equal(applied.previous, '0.4.6');
assert.equal(applied.version, '0.5.0');
assert.equal(await updater.currentVersion(), '0.5.0');
assert.match(await fs.readFile(path.join(vendorCopy, 'lib', 'index.mjs'), 'utf8'), /loadSculta/);
assert.equal((await fs.stat(path.join(vendorCopy, 'wasm', 'sculta.wasm'))).size, files[1][1].length);

// After the update the notice disappears.
assert.equal(await updater.updateNotice(), '');

// --- failure path: dead registry must not touch the installed engine ------
await new Promise((resolve) => server.close(resolve));
const failed = await updater.check({ force: true });
assert.ok(failed.error, 'expected a network error');
assert.equal(failed.available, false);
assert.equal(await updater.currentVersion(), '0.5.0');
await assert.rejects(() => updater.apply(), /cannot check for updates/);
assert.equal(await updater.currentVersion(), '0.5.0');

console.log('UPDATE OK');
console.log(`0.4.6 -> 0.5.0, failure kept 0.5.0, error: ${failed.error}`);

await fs.rm(root, { recursive: true, force: true });
