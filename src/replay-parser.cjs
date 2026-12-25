'use strict';

// Local Brawlhalla replay reader adapted from the MIT-licensed
// ArachnoMLK/My-biggest-work tools/bh/replay.py parser.
// Supported wire-format versions are 261..271 (patches 10.02..11.00).
const zlib = require('node:zlib');

const KEY = Buffer.from([
  107,16,222,60,68,75,209,70,160,16,82,193,178,49,211,106,251,172,17,222,6,104,
  8,120,140,213,179,249,106,64,214,19,12,174,157,197,212,107,84,114,252,87,93,26,
  6,115,194,81,75,176,201,140,120,4,17,122,239,116,62,70,57,160,199,166
]);

const PATCHES = new Map([
  [261, '10.02'], [262, '10.03'], [263, '10.04'], [264, '10.05'], [265, '10.06'],
  [266, '10.07'], [267, '10.08'], [268, '10.09'], [269, '10.10'], [270, '10.11'], [271, '11.00']
]);

const SETTINGS = [
  'flags', 'max_players', 'duration', 'round_duration', 'starting_lives', 'scoring_type_id',
  'score_to_win', 'game_speed', 'damage_multiplier', 'level_set_id', 'item_spawn_ruleset_id',
  'weapon_spawn_rate_id', 'gadget_spawn_rate_id', 'custom_gadget_selection', 'variation'
];

class ReplayFormatError extends Error {
  constructor(message, code = 'REPLAY_FORMAT_ERROR') {
    super(message);
    this.name = 'ReplayFormatError';
    this.code = code;
  }
}

class BitReader {
  constructor(buffer) {
    this.buffer = buffer;
    this.bitLength = buffer.length * 8;
    this.position = 0;
  }

  bits(count) {
    if (!Number.isInteger(count) || count < 0 || count > 32) {
      throw new ReplayFormatError(`Invalid bit count: ${count}`);
    }
    if (this.position + count > this.bitLength) {
      throw new ReplayFormatError('Replay ended before its final marker. The file may be incomplete.');
    }
    if (count === 0) return 0;

    const firstByte = this.position >> 3;
    const lastByte = (this.position + count + 7) >> 3;
    let chunk = 0n;
    for (let i = firstByte; i < lastByte; i += 1) {
      chunk = (chunk << 8n) | BigInt(this.buffer[i]);
    }
    const shift = BigInt((lastByte << 3) - this.position - count);
    const mask = (1n << BigInt(count)) - 1n;
    const value = Number((chunk >> shift) & mask);
    this.position += count;
    return value;
  }

  bit() { return this.bits(1); }
  u32() { return this.bits(32); }

  i32() {
    const value = this.u32();
    return value >= 0x80000000 ? value - 0x100000000 : value;
  }

  str() {
    const length = this.bits(16);
    if (length > 4096) throw new ReplayFormatError('A replay string is unexpectedly long.');
    const bytes = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i += 1) bytes[i] = this.bits(8);
    return bytes.toString('utf8');
  }
}

function add32(...values) {
  let sum = 0;
  for (const value of values) sum = (sum + value) >>> 0;
  return sum;
}

function decodeReplayBytes(raw) {
  let decoded;
  try {
    decoded = zlib.inflateSync(raw, { maxOutputLength: 64 * 1024 * 1024 });
  } catch (error) {
    throw new ReplayFormatError(`The replay container could not be decompressed: ${error.message}`);
  }
  for (let i = 0; i < decoded.length; i += 1) decoded[i] ^= KEY[i & 63];
  return decoded;
}

function diagnoseReplay(rawInput) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (raw.length < 8) throw new ReplayFormatError('The selected file is too small to be a Brawlhalla replay.');
  if (raw.length > 16 * 1024 * 1024) throw new ReplayFormatError('Replay is larger than the 16 MB safety limit.');
  let decoded;
  try {
    decoded = decodeReplayBytes(raw);
  } catch (error) {
    return {
      status: 'decompression-failed',
      rawBytes: raw.length,
      rawSha256: require('node:crypto').createHash('sha256').update(raw).digest('hex'),
      compressedPrefixHex: raw.subarray(0, 16).toString('hex'),
      error: error.message
    };
  }
  const version = decoded.length >= 4 ? decoded.readUInt32BE(0) : null;
  const firstBlockType = decoded.length >= 5 ? (decoded[4] >> 4) & 0x0f : null;
  const report = {
    status: PATCHES.has(version) ? 'known-format' : 'unknown-format',
    rawBytes: raw.length,
    decodedBytes: decoded.length,
    rawSha256: require('node:crypto').createHash('sha256').update(raw).digest('hex'),
    version,
    knownPatch: PATCHES.get(version) || null,
    firstBlockType,
    decodedPrefixHex: decoded.subarray(0, 64).toString('hex'),
    decodedPrefixBase64: decoded.subarray(0, 64).toString('base64'),
    note: 'Local structural diagnostics only. No player names or replay events are parsed.'
  };

  // Probe the existing layout against format 273 without enabling it as a
  // supported format. The result is diagnostic evidence, not compatibility
  // approval and not a promise of playback or export.
  if (version === 273) {
    try {
      const candidate = parseReplay(raw, { allowUnverifiedVersion: true });
      report.compatibilityProbe = {
        status: 'legacy-layout-compatible',
        playerCount: candidate.player_count,
        playlist: candidate.playlist || null,
        levelId: candidate.level_id,
        inputCount: candidate.input_count,
        durationMs: candidate.duration_ms,
        note: 'The 261–271 parser layout completed on this file. Format 273 remains unverified and unsupported.'
      };
    } catch (error) {
      report.compatibilityProbe = {
        status: 'legacy-layout-mismatch',
        errorCode: error.code || null,
        error: error.message,
        note: 'The 261–271 parser layout did not complete on this format 273 file.'
      };
    }
  }
  return report;
}

function parseReplay(rawInput, options = {}) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (raw.length < 8) throw new ReplayFormatError('The selected file is too small to be a Brawlhalla replay.');
  if (raw.length > 16 * 1024 * 1024) throw new ReplayFormatError('Replay is larger than the 16 MB safety limit.');

  const reader = new BitReader(decodeReplayBytes(raw));
  const version = reader.u32();
  const patch = PATCHES.get(version);
  const allowUnverifiedVersion = options?.allowUnverifiedVersion === true && version === 273;
  if (!patch && !allowUnverifiedVersion) {
    throw new ReplayFormatError(
      `Replay format ${version} is not supported by this local adapter. Supported formats: 261–271 (10.02–11.00).`,
      'UNSUPPORTED_REPLAY_VERSION'
    );
  }

  const replay = {
    version,
    patch,
    entities: [],
    inputs: {},
    results: [],
    kos: [],
    faces: [],
    playlist: '',
    online: false,
    settings: null,
    level_id: null,
    duration_ms: 0
  };

  let objectCount = 0;
  let inputCount = 0;
  while (true) {
    if (++objectCount > 100000) throw new ReplayFormatError('Replay contains too many data blocks.');
    const type = reader.bits(4);

    if (type === 3) {
      replay.random_seed = reader.u32();
      replay.playlist_id = reader.u32();
      replay.playlist = replay.playlist_id ? reader.str() : '';
      replay.online = Boolean(reader.bit());
    } else if (type === 4) {
      replay.settings = Object.fromEntries(SETTINGS.map((name) => [name, reader.u32()]));
      replay.level_id = reader.u32();
      const heroCount = reader.bits(16);
      if (heroCount < 1 || heroCount > 5) throw new ReplayFormatError('Replay has an invalid legend count.');
      let checksumTotal = 0;
      let entitiesRead = 0;
      while (reader.bit()) {
        if (++entitiesRead > 8) throw new ReplayFormatError('Replay has an invalid number of players.');
        const entity = { id: reader.i32() };
        if (version >= 268) entity.player_id = reader.u32();
        entity.name = reader.str();
        const cosmetics = Array.from({ length: 6 }, () => reader.u32());
        [entity.color, entity.spawnbot, entity.companion, entity.emitter, entity.trail, entity.theme] = cosmetics;
        let checksum = add32(cosmetics[0] * 5, cosmetics[1] * 93, cosmetics[3] * 97, cosmetics[5] * 53);
        entity.taunts = Array.from({ length: 8 }, () => reader.u32());
        entity.taunts.forEach((value, index) => { checksum = add32(checksum, value * (13 + index)); });
        entity.win_taunt = reader.bits(16);
        entity.lose_taunt = reader.bits(16);
        checksum = add32(checksum, entity.win_taunt * 37, entity.lose_taunt * 41);
        let unknownIndex = 0;
        while (reader.bit()) {
          const word = reader.u32();
          let ones = 0;
          for (let value = word; value; value &= value - 1) ones += 1;
          checksum = add32(checksum, ones * (11 + unknownIndex));
          unknownIndex += 1;
          if (unknownIndex > 64) throw new ReplayFormatError('Replay contains an invalid player metadata block.');
        }
        entity.avatar = reader.bits(16);
        entity.team = reader.i32();
        entity.connection_time = reader.i32();
        checksum = add32(checksum, (entity.team >>> 0) * 43);
        entity.heroes = [];
        for (let i = 0; i < heroCount; i += 1) {
          const hero = { hero_id: reader.u32(), costume: reader.u32(), stance: reader.u32() };
          const top = reader.bit();
          const skin2 = reader.bits(15);
          const morph = reader.bit();
          const skin1 = reader.bits(15);
          hero.weapon_skins = { top, skin2, morph, skin1 };
          const packed = ((top * 32768 + skin2) * 65536 + skin1 + morph * 32768) >>> 0;
          checksum = add32(checksum, hero.hero_id * (17 + i), hero.costume * (7 + i), hero.stance * (3 + i), packed * (2 + i));
          entity.heroes.push(hero);
        }
        entity.bot = Boolean(reader.bit());
        if (reader.bit()) {
          entity.handicap = [reader.u32(), reader.u32(), reader.u32()];
          checksum = add32(checksum, entity.handicap[0] * 31, Math.round(entity.handicap[1] / 10) * 3, Math.round(entity.handicap[2] / 10) * 23);
        } else {
          checksum = add32(checksum, 29);
        }
        checksumTotal = add32(checksumTotal, checksum);
        replay.entities.push(entity);
      }
      const expected = add32(checksumTotal, replay.level_id * 47) % 173;
      const actual = reader.u32();
      if (actual !== expected) throw new ReplayFormatError(`Replay player/map checksum mismatch (format ${version}).`);
    } else if (type === 6) {
      const result = { length_ms: reader.u32(), scores: {} };
      if (reader.bit()) {
        let scoreCount = 0;
        while (reader.bit()) {
          if (++scoreCount > 8) throw new ReplayFormatError('Replay contains too many score entries.');
          const entityId = reader.bits(5);
          const rawScore = reader.bits(16);
          result.scores[entityId] = rawScore > 32767 ? rawScore - 65536 : rawScore;
        }
      }
      result.end_of_match_fanfare = reader.u32();
      replay.results.push(result);
      replay.duration_ms = result.length_ms;
    } else if (type === 5 || type === 7) {
      const events = [];
      while (reader.bit()) {
        if (events.length > 1000) throw new ReplayFormatError('Replay contains too many knockout/score events.');
        events.push([reader.bits(5), reader.i32()]);
      }
      replay[type === 5 ? 'kos' : 'faces'] = events;
    } else if (type === 1) {
      while (reader.bit()) {
        const who = reader.bits(5);
        const count = reader.i32();
        if (count < 0 || count > 2_000_000 || inputCount + count > 2_000_000) {
          throw new ReplayFormatError('Replay has an invalid or excessively large input timeline.');
        }
        const list = replay.inputs[who] || (replay.inputs[who] = []);
        for (let i = 0; i < count; i += 1) {
          const timestamp = reader.u32();
          const flags = reader.bit() ? reader.bits(14) : 0;
          list.push([timestamp, flags]);
        }
        inputCount += count;
      }
    } else if (type === 2) {
      break;
    } else {
      throw new ReplayFormatError(`Unknown replay data block type ${type}.`);
    }
  }

  let lastInputMs = 0;
  for (const inputs of Object.values(replay.inputs)) {
    for (const [timestamp] of inputs) if (timestamp > lastInputMs) lastInputMs = timestamp;
  }
  for (const [, timestamp] of replay.kos) if (timestamp > lastInputMs) lastInputMs = timestamp;
  if (!replay.duration_ms) replay.duration_ms = lastInputMs;

  replay.player_count = replay.entities.length;
  replay.input_count = inputCount;
  replay.duration_seconds = replay.duration_ms / 1000;
  replay.format_supported = true;
  return replay;
}

module.exports = { parseReplay, diagnoseReplay, ReplayFormatError, PATCHES };
