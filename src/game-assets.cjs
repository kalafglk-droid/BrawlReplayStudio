'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inspectAnm } = require('./anm-parser.cjs');
const { inspectSwf } = require('./swf-inspector.cjs');

const MAX_ANM_FILES = 600;
const MAX_ANM_FILE_BYTES = 64 * 1024 * 1024;
const cache = new Map();
const swfCache = new Map();

function findAnimationDirectory(gameDir) {
  const candidates = [
    path.join(gameDir, 'anims'),
    path.join(gameDir, 'Anims'),
    path.join(gameDir, 'assets', 'anims'),
    path.join(gameDir, 'Assets', 'anims')
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch { /* try next candidate */ }
  }
  return null;
}

async function inspectLocalSwf(gameDir) {
  const candidates = ['BrawlhallaAir.swf', 'Brawlhalla.swf'];
  for (const name of candidates) {
    const fullPath = path.join(gameDir, name);
    try {
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile()) continue;
      if (stat.size > 256 * 1024 * 1024 || stat.size < 8) {
        return { file: name, ok: false, message: `حجم SWF خارج النطاق الآمن (${stat.size} bytes).` };
      }
      const cacheKey = `${stat.size}:${stat.mtimeMs}`;
      const cached = swfCache.get(fullPath);
      if (cached?.cacheKey === cacheKey) return cached.result;
      const raw = await fs.promises.readFile(fullPath);
      const inspection = inspectSwf(raw);
      const result = {
        file: name, ok: true, signature: inspection.signature, swfVersion: inspection.swfVersion,
        abcCount: inspection.abcCount, mainAbcName: inspection.mainAbc?.name || null,
        mainAbcSha256: inspection.mainAbc?.sha256 || null,
        mainAbcLength: inspection.mainAbc?.length ?? null,
        knownBuild: inspection.knownBuild,
        message: inspection.knownBuild ? `بصمة كود اللعبة تطابق ${inspection.knownBuild}.`
          : inspection.mainAbc ? 'تم استخراج بصمة ABC الرئيسية، لكنها لا تطابق بصمة إصدار بحثي معروف.'
          : 'لم يُعثر على كتلة ABC رئيسية يمكن تحديدها.'
      };
      swfCache.set(fullPath, { cacheKey, result });
      return result;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      swfCache.delete(fullPath);
      return { file: name, ok: false, message: error.message, code: error.code || 'SWF_INSPECT_FAILED' };
    }
  }
  return { file: null, ok: false, message: 'لم يُعثر على BrawlhallaAir.swf أو Brawlhalla.swf في المجلد المحدد.' };
}

function emptyResult(gameDir, reason) {
  return {
    exists: Boolean(gameDir && fs.existsSync(gameDir)),
    gameDir: gameDir || null,
    animationDirectory: null,
    swf: null,
    profile: 'ANM format profile: 11.00 research specification',
    filesFound: 0,
    filesParsed: 0,
    filesFailed: 0,
    setCount: 0,
    animationCount: 0,
    frameCount: 0,
    boneDataDecoded: false,
    playbackReady: false,
    message: reason,
    errors: []
  };
}

async function scanGameAssets(gameDir) {
  if (!gameDir || !fs.existsSync(gameDir)) return emptyResult(gameDir, 'لم يتم العثور على مجلد اللعبة. حدد مجلد Brawlhalla أولاً.');

  const swf = await inspectLocalSwf(gameDir);
  const animationDirectory = findAnimationDirectory(gameDir);
  if (!animationDirectory) {
    return {
      ...emptyResult(gameDir, 'لم أجد مجلد anims داخل مجلد اللعبة. قد يكون مسار التثبيت مختلفاً أو أن موارد هذا الإصدار مخزنة بطريقة أخرى.'),
      exists: true, swf
    };
  }

  let names;
  try {
    names = (await fs.promises.readdir(animationDirectory))
      .filter((name) => name.toLowerCase().endsWith('.anm'))
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    return { ...emptyResult(gameDir, `تعذرت قراءة مجلد الأنيميشن: ${error.message}`), exists: true, animationDirectory };
  }

  const result = {
    exists: true,
    gameDir,
    animationDirectory,
    swf,
    profile: 'ANM format profile: 11.00 research specification',
    filesFound: names.length,
    filesParsed: 0,
    filesFailed: 0,
    setCount: 0,
    animationCount: 0,
    frameCount: 0,
    boneDataDecoded: false,
    playbackReady: false,
    message: '',
    errors: [],
    sampleAnimations: []
  };

  if (names.length > MAX_ANM_FILES) {
    result.message = `تم العثور على ${names.length} ملفاً، وهو أكثر من حد الفحص الآمن (${MAX_ANM_FILES}). لم يبدأ الفهرسة.`;
    result.filesFailed = names.length;
    return result;
  }

  for (const name of names) {
    const fullPath = path.join(animationDirectory, name);
    try {
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile() || stat.size < 6 || stat.size > MAX_ANM_FILE_BYTES) {
        throw new Error(`حجم الملف خارج النطاق الآمن (${stat.size} bytes).`);
      }
      const cacheKey = `${stat.size}:${stat.mtimeMs}`;
      let summary = cache.get(fullPath);
      if (!summary || summary.cacheKey !== cacheKey) {
        const raw = await fs.promises.readFile(fullPath);
        const parsed = inspectAnm(raw);
        summary = {
          cacheKey,
          setCount: parsed.setCount,
          animationCount: parsed.animationCount,
          frameCount: parsed.frameCount,
          sampleAnimations: parsed.sets.flatMap((set) => set.animations.slice(0, 2).map((animation) => `${set.key}/${animation.name}`)).slice(0, 8)
        };
        cache.set(fullPath, summary);
      }
      result.filesParsed += 1;
      result.setCount += summary.setCount;
      result.animationCount += summary.animationCount;
      result.frameCount += summary.frameCount;
      for (const sample of summary.sampleAnimations) {
        if (result.sampleAnimations.length < 12) result.sampleAnimations.push(sample);
      }
    } catch (error) {
      result.filesFailed += 1;
      if (result.errors.length < 8) result.errors.push({ file: name, message: error.message });
      cache.delete(fullPath);
    }
  }

  // Prune deleted or stale cache entries under this animation folder.
  const livePaths = new Set(names.map((name) => path.join(animationDirectory, name)));
  for (const key of cache.keys()) {
    if (key.startsWith(animationDirectory + path.sep) && !livePaths.has(key)) cache.delete(key);
  }

  result.message = result.filesParsed > 0
    ? `تمت فهرسة ${result.filesParsed} من ${result.filesFound} ملف ANM محلياً. هذا فهرس بيانات أنيميشن فقط وليس محرك تشغيل Replay.`
    : 'لم ينجح تحليل أي ملف ANM وفق مواصفة 11.00. لا نفترض توافق الإصدار الحالي تلقائياً.';
  if (result.filesFailed > 0) {
    result.message += ` تعذّر تحليل ${result.filesFailed} ملفاً؛ راجع تفاصيل الأخطاء.`;
  }
  return result;
}

module.exports = { scanGameAssets, findAnimationDirectory, inspectLocalSwf };
