'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');

const MAX_SWF_BYTES = 256 * 1024 * 1024;
const KNOWN_MAIN_ABC = new Map([
  ['7d308423eaebcc82dfdda4ecc0e57d3abe78569534023aa7f9d776f626356db9', '11.00 (research pin)']
]);

class SwfFormatError extends Error {
  constructor(message, code = 'SWF_FORMAT_ERROR') {
    super(message);
    this.name = 'SwfFormatError';
    this.code = code;
  }
}

function inflateSwf(rawInput) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (raw.length < 8) throw new SwfFormatError('SWF header is truncated.');
  const signature = raw.toString('ascii', 0, 3);
  const version = raw.readUInt8(3);
  const declaredLength = raw.readUInt32LE(4);
  if (declaredLength < 8 || declaredLength > MAX_SWF_BYTES) throw new SwfFormatError('SWF declared length is outside the safety limit.');

  let body;
  if (signature === 'FWS') body = raw.subarray(8);
  else if (signature === 'CWS') {
    try {
      body = zlib.inflateSync(raw.subarray(8), { maxOutputLength: MAX_SWF_BYTES });
    } catch (error) {
      throw new SwfFormatError(`Unable to decompress CWS file: ${error.message}`, 'SWF_DECOMPRESSION_FAILED');
    }
  } else if (signature === 'ZWS') {
    throw new SwfFormatError('ZWS/LZMA SWF compression is not supported by this inspector.', 'SWF_ZWS_UNSUPPORTED');
  } else throw new SwfFormatError(`Unknown SWF signature: ${signature}.`);

  if (body.length !== declaredLength - 8) {
    throw new SwfFormatError(`SWF length mismatch: declared ${declaredLength}, actual ${body.length + 8}.`, 'SWF_SIZE_MISMATCH');
  }
  if (body.length > MAX_SWF_BYTES - 8) throw new SwfFormatError('SWF decompressed body exceeds the safety limit.');
  return { body, signature, version, declaredLength };
}

function inspectSwf(rawInput) {
  const { body, signature, version, declaredLength } = inflateSwf(rawInput);
  // The first SWF record is RECT, followed by frame rate and frame count.
  if (body.length < 5) throw new SwfFormatError('SWF frame header is truncated.');
  const nBits = body.readUInt8(0) >> 3;
  const rectBytes = Math.ceil((5 + (4 * nBits)) / 8);
  let offset = rectBytes + 4;
  if (offset > body.length) throw new SwfFormatError('SWF RECT/frame header runs past the file.');

  const abcBlocks = [];
  let tagCount = 0;
  while (offset + 2 <= body.length) {
    if (++tagCount > 2_000_000) throw new SwfFormatError('SWF contains too many tags.');
    const tagHeader = body.readUInt16LE(offset);
    offset += 2;
    const tagCode = tagHeader >> 6;
    let tagLength = tagHeader & 0x3f;
    if (tagLength === 0x3f) {
      if (offset + 4 > body.length) throw new SwfFormatError('SWF long tag header is truncated.');
      tagLength = body.readUInt32LE(offset);
      offset += 4;
    }
    if (tagLength > body.length - offset) throw new SwfFormatError(`SWF tag ${tagCode} length exceeds file bounds.`);
    const tagStart = offset;
    const tagEnd = offset + tagLength;

    // DoABC (82): flags (u32), null-terminated name, then ABC bytecode.
    if (tagCode === 82 && tagLength >= 5) {
      const flags = body.readUInt32LE(tagStart);
      let nameEnd = tagStart + 4;
      while (nameEnd < tagEnd && body[nameEnd] !== 0) nameEnd += 1;
      if (nameEnd < tagEnd) {
        const name = body.toString('utf8', tagStart + 4, nameEnd);
        const abcStart = nameEnd + 1;
        const abc = body.subarray(abcStart, tagEnd);
        const sha256 = crypto.createHash('sha256').update(abc).digest('hex');
        abcBlocks.push({ name, flags, length: abc.length, sha256 });
      }
    }

    offset = tagEnd;
    if (tagCode === 0) break;
  }

  if (offset < body.length) {
    // SWF may contain padding after End; do not treat it as bytecode.
    const trailingBytes = body.length - offset;
    if (trailingBytes > 16) throw new SwfFormatError(`SWF has ${trailingBytes} unparsed bytes after the End tag.`);
  }

  const main = abcBlocks.find((block) => block.name.toLowerCase() === 'main')
    || abcBlocks.find((block) => block.name.toLowerCase().includes('main'))
    || (abcBlocks.length === 1 ? abcBlocks[0] : null);
  const knownBuild = main ? (KNOWN_MAIN_ABC.get(main.sha256) || null) : null;

  return {
    signature,
    swfVersion: version,
    declaredLength,
    tagCount,
    abcCount: abcBlocks.length,
    mainAbc: main,
    knownBuild,
    trailingBytes: Math.max(0, body.length - offset)
  };
}

module.exports = { SwfFormatError, inspectSwf };
