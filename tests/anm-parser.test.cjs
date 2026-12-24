'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { inspectAnm, decodeAnmAnimation, AnmFormatError } = require('../src/anm-parser.cjs');

function i16(value) { const b = Buffer.alloc(2); b.writeInt16LE(value); return b; }
function u32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; }
function f32(value) { const b = Buffer.alloc(4); b.writeFloatLE(value); return b; }
function f64(value) { const b = Buffer.alloc(8); b.writeDoubleLE(value); return b; }
function utf(value) { const b = Buffer.from(value, 'utf8'); const size = Buffer.alloc(2); size.writeUInt16LE(b.length); return Buffer.concat([size, b]); }

function buildFixture() {
  // Frame 0: two full bones. Frame 1: reuse both bones from frame 0.
  const bone0 = Buffer.concat([
    i16(7), Buffer.from([1, 0, 1, 1, 0]), f32(3), f32(4), Buffer.from([0])
  ]);
  const bone1 = Buffer.concat([
    i16(8), Buffer.from([0, 1, 1]), Buffer.from([1, 5, 128])
  ]);
  const frame0 = Buffer.concat([
    i16(0), Buffer.from([0, 0]), i16(2), Buffer.from([0]), bone0, Buffer.from([0]), bone1
  ]);
  const frame1 = Buffer.concat([
    i16(1), Buffer.from([1]), f64(1), f64(2), Buffer.from([0]), i16(2),
    Buffer.from([1, 1, 1, 0, 9])
  ]);
  const frames = Buffer.concat([frame0, frame1]);
  const animation = Buffer.concat([
    utf('idle'),
    u32(2), u32(0), u32(0), u32(0), u32(0), u32(0),
    u32(1), u32(42),
    u32(frames.length), frames
  ]);
  const payload = Buffer.concat([
    Buffer.from([1]), utf('hero_idle'), utf('hero'), utf('idle_set'), u32(1), animation,
    Buffer.from([0])
  ]);
  return Buffer.concat([u32(payload.length), zlib.deflateSync(payload)]);
}

test('inspectAnm reads local animation metadata without decoding bones', () => {
  const result = inspectAnm(buildFixture());
  assert.equal(result.setCount, 1);
  assert.equal(result.animationCount, 1);
  assert.equal(result.frameCount, 2);
  assert.equal(result.sets[0].key, 'hero_idle');
  assert.equal(result.sets[0].animations[0].name, 'idle');
  assert.equal(result.sets[0].animations[0].dataCount, 1);
});

test('decodeAnmAnimation resolves full and delta-coded bone frames', () => {
  const result = decodeAnmAnimation(buildFixture(), { setKey: 'hero_idle', animationIndex: 0 });
  assert.equal(result.frames.length, 2);
  const [first, second] = result.frames;
  assert.deepEqual(first.bones[0].matrix, [1, 0, 0, 1]);
  assert.deepEqual(first.bones[0].xy, [3, 4]);
  assert.equal(first.bones[1].frame, 5);
  assert.equal(first.bones[1].alpha, 128 / 255);
  assert.deepEqual(second.pointA, [1, 2]);
  assert.equal(second.bones[0].id, 7);
  assert.equal(second.bones[1].frame, 9);
});

test('decodeAnmAnimation can select by animation name', () => {
  const result = decodeAnmAnimation(buildFixture(), { setKey: 'hero_idle', animationName: 'idle' });
  assert.equal(result.name, 'idle');
  assert.equal(result.frames.length, 2);
});

test('inspectAnm rejects mismatched uncompressed sizes', () => {
  const fixture = buildFixture();
  fixture.writeUInt32LE(fixture.readUInt32LE(0) + 1, 0);
  assert.throws(() => inspectAnm(fixture), (error) => error instanceof AnmFormatError && error.code === 'ANM_SIZE_MISMATCH');
});
