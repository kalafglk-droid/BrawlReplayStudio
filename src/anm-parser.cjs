'use strict';

// Brawlhalla .anm container reader for the documented patch 11.00 layout.
// This module parses metadata without retaining game assets or decoding every bone.
// Format reference: ArachnoMLK/My-biggest-work PR #19 (MIT), docs/anm-format.md.
const zlib = require('node:zlib');

const LIMITS = Object.freeze({
  compressedBytes: 64 * 1024 * 1024,
  decompressedBytes: 256 * 1024 * 1024,
  sets: 20_000,
  animationsPerSet: 100_000,
  totalAnimations: 200_000,
  dataWords: 1_000_000,
  frames: 1_000_000,
  bonesPerFrame: 4_096,
  utfBytes: 65_535
});

class AnmFormatError extends Error {
  constructor(message, code = 'ANM_FORMAT_ERROR') {
    super(message);
    this.name = 'AnmFormatError';
    this.code = code;
  }
}

class Reader {
  constructor(buffer, label = 'ANM') {
    this.buffer = buffer;
    this.offset = 0;
    this.label = label;
  }

  ensure(size) {
    if (!Number.isSafeInteger(size) || size < 0 || this.offset + size > this.buffer.length) {
      throw new AnmFormatError(`${this.label}: truncated data at byte ${this.offset}.`, 'ANM_TRUNCATED');
    }
  }

  skip(size) { this.ensure(size); this.offset += size; }
  u8() { this.ensure(1); return this.buffer.readUInt8(this.offset++); }
  bool() { return this.u8() !== 0; }
  i8() { this.ensure(1); const value = this.buffer.readInt8(this.offset); this.offset += 1; return value; }
  u16() { this.ensure(2); const value = this.buffer.readUInt16LE(this.offset); this.offset += 2; return value; }
  i16() { this.ensure(2); const value = this.buffer.readInt16LE(this.offset); this.offset += 2; return value; }
  u32() { this.ensure(4); const value = this.buffer.readUInt32LE(this.offset); this.offset += 4; return value; }
  f32() { this.ensure(4); const value = this.buffer.readFloatLE(this.offset); this.offset += 4; return value; }
  f64() { this.ensure(8); const value = this.buffer.readDoubleLE(this.offset); this.offset += 8; return value; }
  pairF32() { return [this.f32(), this.f32()]; }
  utf() {
    const length = this.u16();
    if (length > LIMITS.utfBytes) throw new AnmFormatError(`${this.label}: UTF string exceeds safety limit.`);
    this.ensure(length);
    const value = this.buffer.toString('utf8', this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

function decompressAnm(rawInput) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (raw.length < 6) throw new AnmFormatError('الملف أصغر من أن يكون ANM صالحاً.', 'ANM_TOO_SMALL');
  if (raw.length > LIMITS.compressedBytes) throw new AnmFormatError('ملف ANM يتجاوز حد الأمان للحجم المضغوط.', 'ANM_TOO_LARGE');

  const declaredSize = raw.readUInt32LE(0);
  if (declaredSize === 0 || declaredSize > LIMITS.decompressedBytes) {
    throw new AnmFormatError(`حجم ANM بعد فك الضغط غير معقول (${declaredSize} bytes).`, 'ANM_BAD_SIZE');
  }

  let payload;
  try {
    payload = zlib.inflateSync(raw.subarray(4), { maxOutputLength: LIMITS.decompressedBytes });
  } catch (error) {
    throw new AnmFormatError(`تعذر فك ضغط ANM: ${error.message}`, 'ANM_DECOMPRESSION_FAILED');
  }
  if (payload.length !== declaredSize) {
    throw new AnmFormatError(`حجم ANM المعلن ${declaredSize} لا يطابق الناتج ${payload.length}.`, 'ANM_SIZE_MISMATCH');
  }
  return { payload, declaredSize };
}

function readAnimationHeader(reader, decodeFramesForAnimation, collectData = false) {
  const name = reader.utf();
  const header = Array.from({ length: 6 }, () => reader.u32());
  const [frameCount, loopStart, recoveryStart, freeStart, previewFrame, baseStart] = header;
  if (frameCount > LIMITS.frames) throw new AnmFormatError(`الأنيميشن ${name} يحتوي عدداً مبالغاً من الإطارات.`);
  const dataCount = reader.u32();
  if (dataCount > LIMITS.dataWords) throw new AnmFormatError(`قائمة بيانات الأنيميشن ${name} تتجاوز حد الأمان.`);
  const data = [];
  if (collectData) {
    for (let i = 0; i < dataCount; i += 1) data.push(reader.u32());
  } else {
    reader.skip(dataCount * 4);
  }
  const framesBytes = reader.u32();
  reader.ensure(framesBytes);
  const frameOffset = reader.offset;
  const decodeFrames = typeof decodeFramesForAnimation === 'function'
    ? Boolean(decodeFramesForAnimation(name))
    : Boolean(decodeFramesForAnimation);
  const keepData = typeof collectData === 'function' ? Boolean(collectData(name)) : Boolean(collectData);
  if (keepData) {
    const frameBuffer = reader.buffer.subarray(frameOffset, frameOffset + framesBytes);
    const frames = decodeFramesBlock(frameBuffer, frameCount, name);
    reader.skip(framesBytes);
    return { name, frameCount, loopStart, recoveryStart, freeStart, previewFrame, baseStart, data, dataCount, framesBytes, frames };
  }
  reader.skip(framesBytes);
  return { name, frameCount, loopStart, recoveryStart, freeStart, previewFrame, baseStart, data, dataCount, framesBytes, frameOffset };
}

function readPoint(reader) {
  return reader.bool() ? [reader.f64(), reader.f64()] : null;
}

function readFullBone(reader, previousBone, label) {
  const id = reader.i16();
  const opaque = reader.bool();
  let matrix;

  if (reader.bool()) {
    if (!previousBone) throw new AnmFormatError(`${label}: matrix delta has no previous bone.`);
    matrix = previousBone.matrix;
  } else if (reader.bool()) {
    if (reader.bool()) matrix = [1, 0, 0, 1];
    else {
      const a = reader.f32();
      const b = reader.f32();
      matrix = [a, b, b, -a];
    }
  } else {
    matrix = [reader.f32(), reader.f32(), reader.f32(), reader.f32()];
  }

  let xy;
  if (reader.bool()) {
    if (!previousBone) throw new AnmFormatError(`${label}: translation delta has no previous bone.`);
    xy = previousBone.xy;
  } else xy = reader.pairF32();

  const frame = reader.bool() ? reader.i8() : 1;
  const alpha = opaque ? 1 : reader.u8() / 255;
  if (![...matrix, ...xy, alpha].every(Number.isFinite)) {
    throw new AnmFormatError(`${label}: non-finite bone values.`);
  }
  return { id, matrix: [...matrix], xy: [...xy], frame, alpha };
}

function decodeFramesBlock(buffer, frameCount, animationName) {
  const reader = new Reader(buffer, `ANM animation ${animationName}`);
  const frames = [];
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    const frame = {
      id: reader.i16(),
      pointA: readPoint(reader),
      pointB: readPoint(reader),
      bones: []
    };
    const boneCount = reader.i16();
    if (boneCount < 0 || boneCount > LIMITS.bonesPerFrame) {
      throw new AnmFormatError(`${animationName} frame ${frameIndex}: invalid bone count ${boneCount}.`);
    }

    const previousFrame = frames[frameIndex - 1];
    for (let boneIndex = 0; boneIndex < boneCount; boneIndex += 1) {
      if (reader.bool()) {
        if (!previousFrame?.bones[boneIndex]) {
          throw new AnmFormatError(`${animationName} frame ${frameIndex}: reused bone ${boneIndex} is missing.`);
        }
        const bone = { ...previousFrame.bones[boneIndex], matrix: [...previousFrame.bones[boneIndex].matrix], xy: [...previousFrame.bones[boneIndex].xy] };
        if (!reader.bool()) bone.frame = reader.i8();
        frame.bones.push(bone);
      } else {
        frame.bones.push(readFullBone(reader, frame.bones[boneIndex - 1] || null, `${animationName} frame ${frameIndex} bone ${boneIndex}`));
      }
    }
    frames.push(frame);
  }
  if (reader.offset !== buffer.length) {
    throw new AnmFormatError(`${animationName}: ${buffer.length - reader.offset} trailing frame bytes were not understood.`, 'ANM_TRAILING_FRAME_BYTES');
  }
  return frames;
}

function parseContainer(rawInput, target = null) {
  const { payload, declaredSize } = decompressAnm(rawInput);
  const reader = new Reader(payload);
  const sets = [];
  let totalAnimations = 0;
  let totalFrames = 0;
  let targetResult = null;

  while (reader.bool()) {
    if (sets.length >= LIMITS.sets) throw new AnmFormatError('ANM contains too many animation sets.');
    const key = reader.utf();
    const names = [reader.utf(), reader.utf()];
    const animationCount = reader.u32();
    if (animationCount > LIMITS.animationsPerSet || totalAnimations + animationCount > LIMITS.totalAnimations) {
      throw new AnmFormatError(`ANM set ${key} contains too many animations.`);
    }

    const animations = [];
    for (let index = 0; index < animationCount; index += 1) {
      const shouldDecode = target && target.setKey === key && (
        target.animationIndex === index ||
        (target.animationIndex === undefined && typeof target.animationName === 'string')
      );
      const decodeThisAnimation = (name) => Boolean(shouldDecode && (
        target.animationIndex === index || name === target.animationName
      ));
      const animation = readAnimationHeader(reader, decodeThisAnimation, decodeThisAnimation);
      animation.index = index;
      animations.push({
        name: animation.name,
        frameCount: animation.frameCount,
        loopStart: animation.loopStart,
        recoveryStart: animation.recoveryStart,
        freeStart: animation.freeStart,
        previewFrame: animation.previewFrame,
        baseStart: animation.baseStart,
        dataCount: animation.dataCount,
        framesBytes: animation.framesBytes
      });
      totalAnimations += 1;
      totalFrames += animation.frameCount;

      const isTargetSet = target && target.setKey === key;
      const isTargetAnimation = isTargetSet && (
        target.animationIndex === index ||
        (target.animationIndex === undefined && animation.name === target.animationName)
      );
      if (isTargetAnimation) targetResult = { ...animation, setKey: key, setNames: names };
    }
    sets.push({ key, names, animations });
  }

  if (reader.offset !== payload.length) {
    throw new AnmFormatError(`ANM contains ${payload.length - reader.offset} trailing bytes.`, 'ANM_TRAILING_BYTES');
  }
  return { declaredSize, decompressedSize: payload.length, sets, totalAnimations, totalFrames, targetResult };
}

function inspectAnm(rawInput) {
  const parsed = parseContainer(rawInput);
  return {
    declaredSize: parsed.declaredSize,
    decompressedSize: parsed.decompressedSize,
    setCount: parsed.sets.length,
    animationCount: parsed.totalAnimations,
    frameCount: parsed.totalFrames,
    sets: parsed.sets.map((set) => ({
      key: set.key,
      names: set.names,
      animations: set.animations
    }))
  };
}

function decodeAnmAnimation(rawInput, selector = {}) {
  if (!selector || typeof selector.setKey !== 'string' ||
      (!Number.isInteger(selector.animationIndex) && typeof selector.animationName !== 'string')) {
    throw new TypeError('selector must include setKey and animationIndex or animationName.');
  }
  const parsed = parseContainer(rawInput, selector);
  if (!parsed.targetResult) throw new AnmFormatError('The requested animation was not found.', 'ANM_ANIMATION_NOT_FOUND');
  return parsed.targetResult;
}

module.exports = { AnmFormatError, inspectAnm, decodeAnmAnimation };
