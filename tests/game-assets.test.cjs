'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { scanGameAssets } = require('../src/game-assets.cjs');
const { inspectSwf } = require('../src/swf-inspector.cjs');

function u16(value) { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; }
function u32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; }
function utf(value) { const b = Buffer.from(value); return Buffer.concat([u16(b.length), b]); }
function makeEmptyAnimationAnm() {
  const animation = Buffer.concat([utf('idle'), u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), u32(0)]);
  const payload = Buffer.concat([Buffer.from([1]), utf('hero'), utf('Hero'), utf('Base'), u32(1), animation, Buffer.from([0])]);
  return Buffer.concat([u32(payload.length), zlib.deflateSync(payload)]);
}

test('scanGameAssets indexes local ANM metadata and caches unchanged files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'brs-assets-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const anims = path.join(root, 'anims');
  await fs.mkdir(anims);
  await fs.writeFile(path.join(anims, 'hero.anm'), makeEmptyAnimationAnm());
  await fs.writeFile(path.join(root, 'BrawlhallaAir.swf'), makeSwfWithMainAbc());

  const result = await scanGameAssets(root);
  assert.equal(result.filesFound, 1);
  assert.equal(result.filesParsed, 1);
  assert.equal(result.filesFailed, 0);
  assert.equal(result.animationCount, 1);
  assert.equal(result.swf.ok, true);
  assert.equal(result.swf.mainAbcName, 'main');
  assert.equal(result.swf.mainAbcSha256.length, 64);
  assert.equal(result.message.includes('محرك تشغيل Replay'), true);
});


function makeSwfWithMainAbc() {
  const body = Buffer.concat([
    Buffer.from([0x08, 0x00, 0x00, 0x00, 0x01, 0x00]), // RECT, frame rate, frame count
    u16((82 << 6) | 12), u32(0), Buffer.from('main\0', 'utf8'), Buffer.from([1, 2, 3]),
    u16(0) // End tag
  ]);
  const header = Buffer.alloc(8);
  header.write('FWS', 0, 'ascii');
  header.writeUInt8(10, 3);
  header.writeUInt32LE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

test('SWF inspector extracts only the named main ABC fingerprint', () => {
  const result = inspectSwf(makeSwfWithMainAbc());
  assert.equal(result.signature, 'FWS');
  assert.equal(result.abcCount, 1);
  assert.equal(result.mainAbc.name, 'main');
  assert.equal(result.mainAbc.length, 3);
  assert.equal(result.mainAbc.sha256.length, 64);
  assert.equal(result.knownBuild, null);
});
