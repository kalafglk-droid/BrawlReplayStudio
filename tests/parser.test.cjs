'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { parseReplay, diagnoseReplay } = require('../src/replay-parser.cjs');

class BitWriter {
  constructor() { this.bits = []; }
  write(value, count) {
    const n = BigInt(value);
    for (let i = count - 1; i >= 0; i -= 1) this.bits.push(Number((n >> BigInt(i)) & 1n));
  }
  bytes() {
    while (this.bits.length % 8) this.bits.push(0);
    const out = Buffer.alloc(this.bits.length / 8);
    for (let i = 0; i < this.bits.length; i += 1) out[i >> 3] |= this.bits[i] << (7 - (i & 7));
    return out;
  }
}

function encodeDecoded(decoded) {
  const key = [107,16,222,60,68,75,209,70,160,16,82,193,178,49,211,106,251,172,17,222,6,104,8,120,140,213,179,249,106,64,214,19,12,174,157,197,212,107,84,114,252,87,93,26,6,115,194,81,75,176,201,140,120,4,17,122,239,116,62,70,57,160,199,166];
  const encoded = Buffer.from(decoded);
  for (let i = 0; i < encoded.length; i += 1) encoded[i] ^= key[i & 63];
  return zlib.deflateSync(encoded);
}

function buildSyntheticReplay(version = 271) {
  const w = new BitWriter();
  w.write(version, 32);
  // Header object.
  w.write(3, 4); w.write(12345, 32); w.write(0, 32); w.write(1, 1);
  // Game data object: empty player list, level id 1, valid checksum.
  w.write(4, 4);
  for (let i = 0; i < 15; i += 1) w.write(i === 2 ? 240 : 0, 32);
  w.write(1, 32); w.write(1, 16); w.write(0, 1); w.write(47, 32);
  // Final result.
  w.write(6, 4); w.write(42000, 32); w.write(0, 1); w.write(0, 32);
  // Empty KO events.
  w.write(5, 4); w.write(0, 1);
  // One player input stream with two changes.
  w.write(1, 4); w.write(1, 1); w.write(1, 5); w.write(2, 32);
  w.write(0, 32); w.write(1, 1); w.write(1, 14);
  w.write(41600, 32); w.write(1, 1); w.write(2, 14);
  w.write(0, 1); // End the list of player streams.
  // End object.
  w.write(2, 4);

  return encodeDecoded(w.bytes());
}

function buildUnsupportedReplay(version = 272) {
  const w = new BitWriter();
  w.write(version, 32);
  return encodeDecoded(w.bytes());
}

test('parses a supported local replay and derives the clip duration', () => {
  const parsed = parseReplay(buildSyntheticReplay());
  assert.equal(parsed.version, 271);
  assert.equal(parsed.patch, '11.00');
  assert.equal(parsed.duration_ms, 42000);
  assert.equal(parsed.player_count, 0);
  assert.equal(parsed.input_count, 2);
  assert.deepEqual(parsed.inputs['1'], [[0, 1], [41600, 2]]);
});

test('reports unsupported replay versions clearly', () => {
  assert.throws(() => parseReplay(buildUnsupportedReplay()), (error) => error.code === 'UNSUPPORTED_REPLAY_VERSION');
});

test('probes format 273 using the old layout without enabling support', () => {
  const report = diagnoseReplay(buildSyntheticReplay(273));
  assert.equal(report.status, 'unknown-format');
  assert.equal(report.version, 273);
  assert.equal(report.knownPatch, null);
  assert.equal(report.compatibilityProbe.status, 'legacy-layout-compatible');
  assert.equal(report.compatibilityProbe.durationMs, 42000);
  assert.equal(report.compatibilityProbe.inputCount, 2);
});

test('reports when a format 273 file cannot be parsed with the old layout', () => {
  const report = diagnoseReplay(buildUnsupportedReplay(273));
  assert.equal(report.status, 'unknown-format');
  assert.equal(report.version, 273);
  assert.equal(report.knownPatch, null);
  assert.equal(report.compatibilityProbe.status, 'legacy-layout-mismatch');
  assert.equal(report.rawBytes > 0, true);
  assert.equal(report.decodedBytes > 0, true);
  assert.equal(report.decodedPrefixHex.startsWith('00000111'), true);
  assert.match(report.rawSha256, /^[a-f0-9]{64}$/);
});
