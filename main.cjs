'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { parseReplay, diagnoseReplay } = require('./src/replay-parser.cjs');
const { scanGameAssets } = require('./src/game-assets.cjs');
const { parseGitHubRepository, compareVersions, extractSha256, isTrustedGitHubReleaseUrl } = require('./src/update-utils.cjs');

const APP_VERSION = app.getVersion();
const APP_BUILD = (() => {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8'));
    return Number.isSafeInteger(info.build) && info.build >= 0 ? info.build : 0;
  } catch { return 0; }
})();
const DEFAULT_UPDATE_CONFIG_PATH = path.join(__dirname, 'update-config.json');
const UPDATE_ASSET_NAME = 'BrawlReplayStudio-update.zip';
const UPDATE_INSTALLER_ASSET_NAME = 'BrawlReplayStudio-Setup.exe';
const DEFAULT_REPLAYS = path.join(os.homedir(), 'BrawlhallaReplays');
const DEFAULT_GAME_DIR = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam', 'steamapps', 'common', 'Brawlhalla');
const ENGINE_REPO_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'BrawlReplayStudio', 'engine', 'My-biggest-work-integration-11.00');

let mainWindow;
let replayWatcher;
let scanInterval;
let gameInterval;
let lastSeen = new Map();
let lastGameFingerprint = null;
let latestAssetIndex = null;
let assetScanPromise = null;
let settings = {
  replaysDir: DEFAULT_REPLAYS,
  gameDir: DEFAULT_GAME_DIR,
  exportDir: path.join(os.homedir(), 'Videos', 'Brawl Replay Studio')
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...settings, ...saved };
  } catch { /* first run */ }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (error) {
    send('app:notice', { type: 'error', message: `تعذر حفظ الإعدادات: ${error.message}` });
  }
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function isReplayFile(name) {
  return typeof name === 'string' && name.toLowerCase().endsWith('.replay');
}

async function waitForStableFile(filePath, options = {}) {
  const samplesRequired = options.samplesRequired ?? 3;
  const delayMs = options.delayMs ?? 350;
  const timeoutMs = options.timeoutMs ?? 12000;
  const startedAt = Date.now();
  let previous = null;
  let stableSamples = 0;

  while (Date.now() - startedAt < timeoutMs) {
    let current;
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) throw new Error('المسار المحدد ليس ملفاً.');
      current = `${stat.size}:${stat.mtimeMs}`;
    } catch (error) {
      if (error.code === 'ENOENT') {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }

    if (current === previous) stableSamples += 1;
    else stableSamples = 0;
    if (stableSamples >= samplesRequired - 1) return;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error('الملف ما زال قيد الكتابة. انتظر اكتمال حفظ المباراة ثم حدّث المكتبة.');
}

function scanReplays() {
  const directory = settings.replaysDir;
  if (!fs.existsSync(directory)) return { directory, exists: false, files: [] };

  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
  catch (error) { return { directory, exists: true, error: error.message, files: [] }; }

  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isReplayFile(entry.name)) continue;
    const fullPath = path.join(directory, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      files.push({
        name: entry.name,
        path: fullPath,
        size: stat.size,
        modifiedAt: stat.mtimeMs,
        createdAt: stat.birthtimeMs
      });
    } catch { /* file may have been removed while the directory is scanned */ }
  }
  files.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return { directory, exists: true, files: files.slice(0, 500) };
}

function announceLibraryChanges() {
  const snapshot = scanReplays();
  const nextSeen = new Map(snapshot.files.map((file) => [file.path, `${file.size}:${file.modifiedAt}`]));
  const added = snapshot.files.filter((file) => !lastSeen.has(file.path));
  const changed = snapshot.files.filter((file) => lastSeen.has(file.path) && lastSeen.get(file.path) !== nextSeen.get(file.path));
  lastSeen = nextSeen;
  send('library:changed', { ...snapshot, added, changed });
}

function restartWatcher() {
  if (replayWatcher) {
    try { replayWatcher.close(); } catch { /* ignore */ }
    replayWatcher = null;
  }
  const directory = settings.replaysDir;
  try {
    if (fs.existsSync(directory)) {
      replayWatcher = fs.watch(directory, { persistent: false }, () => announceLibraryChanges());
      replayWatcher.on('error', () => {
        if (replayWatcher) { try { replayWatcher.close(); } catch {} replayWatcher = null; }
      });
    }
  } catch { replayWatcher = null; }
  lastSeen = new Map(scanReplays().files.map((file) => [file.path, `${file.size}:${file.modifiedAt}`]));
  announceLibraryChanges();
}

function gameSnapshot() {
  const directory = settings.gameDir;
  if (!directory || !fs.existsSync(directory)) return { exists: false, directory, fingerprint: null };
  const names = ['Brawlhalla.exe', 'BrawlhallaGame.exe', 'BrawlhallaAir.swf'];
  let parts = [];
  for (const name of names) {
    const fullPath = path.join(directory, name);
    try {
      const stat = fs.statSync(fullPath);
      parts.push(`${name}:${stat.size}:${stat.mtimeMs}`);
    } catch { /* optional file */ }
  }
  try {
    const archives = fs.readdirSync(directory).filter((name) => name.toLowerCase().endsWith('.swz')).sort();
    for (const name of archives) {
      const stat = fs.statSync(path.join(directory, name));
      parts.push(`${name}:${stat.size}:${stat.mtimeMs}`);
    }
  } catch { /* directory may be unavailable */ }
  try {
    const animDir = path.join(directory, 'anims');
    const animations = fs.readdirSync(animDir).filter((name) => name.toLowerCase().endsWith('.anm')).sort();
    parts.push(`anims:${animations.length}`);
    for (const name of animations) {
      const stat = fs.statSync(path.join(animDir, name));
      parts.push(`anm:${name}:${stat.size}:${stat.mtimeMs}`);
    }
  } catch { /* animation folder may not exist in this install */ }
  if (parts.length === 0) return { exists: true, directory, fingerprint: null };
  const fingerprint = crypto.createHash('sha256').update(parts.join('|')).digest('hex');
  return { exists: true, directory, fingerprint, filesChecked: parts.length };
}

function checkGameUpdate() {
  const snapshot = gameSnapshot();
  if (!snapshot.fingerprint) {
    send('game:status', { ...snapshot, changed: false, message: 'لم يتم تحديد مجلد اللعبة أو لم يتم العثور على ملفاتها الأساسية.' });
    return;
  }
  const changed = lastGameFingerprint !== null && lastGameFingerprint !== snapshot.fingerprint;
  if (lastGameFingerprint === null) lastGameFingerprint = snapshot.fingerprint;
  else if (changed) {
    lastGameFingerprint = snapshot.fingerprint;
    send('game:status', {
      ...snapshot,
      changed: true,
      message: 'اكتُشف تحديث أو تغيير في ملفات اللعبة. سيُعاد فحص موارد الأنيميشن محلياً؛ لا نفترض توافق صيغة Replay تلقائياً.'
    });
    refreshAssetIndex();
  } else {
    send('game:status', { ...snapshot, changed: false, message: 'ملفات اللعبة لم تتغير منذ بدء المراقبة.' });
  }
}

async function refreshAssetIndex() {
  if (assetScanPromise) return assetScanPromise;
  assetScanPromise = scanGameAssets(settings.gameDir)
    .then((snapshot) => {
      latestAssetIndex = snapshot;
      send('assets:status', snapshot);
      return snapshot;
    })
    .catch((error) => {
      const snapshot = {
        exists: false, gameDir: settings.gameDir, animationDirectory: null,
        filesFound: 0, filesParsed: 0, filesFailed: 0, setCount: 0,
        animationCount: 0, frameCount: 0, boneDataDecoded: false,
        playbackReady: false, message: `تعذر فهرسة موارد اللعبة: ${error.message}`, errors: []
      };
      latestAssetIndex = snapshot;
      send('assets:status', snapshot);
      return snapshot;
    })
    .finally(() => { assetScanPromise = null; });
  return assetScanPromise;
}


function readUpdateConfig() {
  const userConfigPath = path.join(app.getPath('userData'), 'update-config.json');
  let config = null;
  for (const candidate of [userConfigPath, DEFAULT_UPDATE_CONFIG_PATH]) {
    try {
      config = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (config && typeof config === 'object') break;
    } catch { config = null; }
  }
  if (!config) config = {};
  const owner = String(config.owner || '').trim();
  const repo = String(config.repo || '').trim();
  const parsed = owner && repo ? parseGitHubRepository(`${owner}/${repo}`) : null;
  if (!parsed) return { configured: false, owner: '', repo: '', assetName: UPDATE_ASSET_NAME };
  return { configured: true, owner: parsed.owner, repo: parsed.repo, assetName: String(config.assetName || UPDATE_ASSET_NAME) };
}

function configureUpdateRepository(input) {
  const parsed = parseGitHubRepository(input);
  if (!parsed) throw new Error('أدخل رابط GitHub صحيحاً أو OWNER/REPO، لمستودع التطبيق العام.');
  const configPath = path.join(app.getPath('userData'), 'update-config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({
    owner: parsed.owner,
    repo: parsed.repo,
    assetName: UPDATE_ASSET_NAME
  }, null, 2), 'utf8');
  return readUpdateConfig();
}

async function fetchLatestRelease() {
  const config = readUpdateConfig();
  if (!config.configured) {
    return { status: 'not-configured', currentVersion: APP_VERSION, message: 'أدخل مستودع التطبيق العام بصيغة OWNER/REPO لربط التحديثات مرة واحدة.' };
  }
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/releases/latest`;
  const response = await fetch(apiUrl, {
    headers: { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Brawl-Replay-Studio-Updater' },
    signal: AbortSignal.timeout(15000)
  });
  if (response.status === 404) {
    throw new Error('لم يُعثر على إصدار منشور. يجب نشر أول Release في مستودع التطبيق ليعمل زر التحديث.');
  }
  if (!response.ok) throw new Error(`تعذر فحص GitHub Releases (HTTP ${response.status}). تأكد أن مستودع التحديثات عام وأن الاتصال يعمل.`);
  const release = await response.json();
  if (release.draft || release.prerelease) throw new Error('آخر إصدار منشور تجريبي أو مسودة؛ انشر إصداراً مستقراً أولاً.');
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(latestVersion)) throw new Error('وسم إصدار GitHub غير صالح. استخدم صيغة مثل v0.5.2.');
  const assetName = UPDATE_ASSET_NAME;
  const asset = (release.assets || []).find((item) => item.name === assetName);
  const manifestAsset = (release.assets || []).find((item) => item.name === 'BrawlReplayStudio-update.json');
  let updateManifest = null;
  if (manifestAsset?.browser_download_url) {
    try {
      const manifestUrl = new URL(manifestAsset.browser_download_url);
      if (manifestUrl.hostname === 'github.com' && manifestUrl.protocol === 'https:') {
        const manifestResponse = await fetch(manifestAsset.browser_download_url, {
          headers: { 'User-Agent': 'Brawl-Replay-Studio-Updater' },
          signal: AbortSignal.timeout(15000)
        });
        if (manifestResponse.ok) updateManifest = await manifestResponse.json();
      }
    } catch { updateManifest = null; }
  }
  if (!asset || !asset.browser_download_url) throw new Error(`الإصدار ${latestVersion} لا يحتوي ملف التحديث ${assetName}.`);
  const remoteBuild = Number.isSafeInteger(updateManifest?.build) ? updateManifest.build : 0;
  const newer = remoteBuild > APP_BUILD || compareVersions(latestVersion, APP_VERSION) > 0;
  return {
    status: newer ? 'available' : 'up-to-date',
    currentVersion: APP_VERSION,
    currentBuild: APP_BUILD,
    latestBuild: remoteBuild,
    latestVersion,
    releaseName: release.name || `v${latestVersion}`,
    notes: String(release.body || '').slice(0, 3000),
    publishedAt: release.published_at || null,
    htmlUrl: release.html_url || null,
    asset: {
      name: asset.name,
      url: asset.browser_download_url,
      digest: asset.digest || null,
      size: asset.size || 0
    },
    owner: config.owner,
    repo: config.repo,
    message: newer ? `يتوفر تحديث جديد: ${latestVersion}` : 'أنت تستخدم أحدث إصدار منشور.'
  };
}

async function downloadAndInstallUpdate() {
  const release = await fetchLatestRelease();
  if (release.status !== 'available') return release;
  const config = readUpdateConfig();
  if (!isTrustedGitHubReleaseUrl(release.asset.url, config.owner, config.repo)) throw new Error('رابط ملف التحديث خارج مستودع GitHub المتوقع. تم إيقاف التنزيل.');

  const response = await fetch(release.asset.url, {
    headers: { 'User-Agent': 'Brawl-Replay-Studio-Updater', 'Accept': 'application/octet-stream' },
    redirect: 'follow',
    signal: AbortSignal.timeout(600000)
  });
  if (!response.ok) throw new Error(`فشل تنزيل التحديث (HTTP ${response.status}).`);
  const totalBytes = Number(response.headers.get('content-length')) || Number(release.asset.size) || 0;
  const chunks = [];
  let downloaded = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      if (downloaded > 250 * 1024 * 1024) throw new Error('حجم ملف التحديث أكبر من حد الأمان (250 MB).');
      chunks.push(Buffer.from(value));
      send('app:update-status', {
        state: 'downloading', downloaded, totalBytes,
        percent: totalBytes ? Math.min(100, Math.round(downloaded / totalBytes * 100)) : null,
        message: totalBytes
          ? `جارٍ تنزيل التحديث… ${Math.round(downloaded / 1024)} KB / ${Math.round(totalBytes / 1024)} KB`
          : `جارٍ تنزيل التحديث… ${Math.round(downloaded / 1024)} KB`
      });
    }
  } else {
    const fallback = Buffer.from(await response.arrayBuffer());
    downloaded = fallback.length;
    chunks.push(fallback);
  }
  const buffer = Buffer.concat(chunks);
  if (!buffer.length || buffer.length > 250 * 1024 * 1024) throw new Error('حجم ملف التحديث غير صالح.');

  let expectedSha = extractSha256(release.asset.digest);
  if (!expectedSha) {
    const tag = encodeURIComponent(`v${release.latestVersion}`);
    const checksumAssetUrl = `https://github.com/${config.owner}/${config.repo}/releases/download/${tag}/SHA256SUMS.txt`;
    const checksumResponse = await fetch(checksumAssetUrl, {
      headers: { 'User-Agent': 'Brawl-Replay-Studio-Updater' },
      signal: AbortSignal.timeout(20000)
    });
    if (checksumResponse.ok) expectedSha = extractSha256(await checksumResponse.text(), UPDATE_ASSET_NAME);
  }
  if (!expectedSha) throw new Error('ملف الإصدار لا يحتوي SHA-256 موثوقاً. لن يتم تثبيت تحديث غير قابل للتحقق.');
  const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) throw new Error('فشل التحقق من سلامة التحديث (SHA-256 غير مطابق).');

  const updateDir = path.join(app.getPath('userData'), 'updates');
  await fs.promises.mkdir(updateDir, { recursive: true });

  if (app.isPackaged) {
    const archivePath = path.join(updateDir, `BrawlReplayStudio-update-${release.latestVersion}-${Date.now()}.zip`);
    await fs.promises.writeFile(archivePath, buffer);
    const updaterPath = path.join(updateDir, 'apply-packaged-update.ps1');
    const updaterSource = String.raw`param(
      [Parameter(Mandatory=$true)][string]$ArchivePath,
      [Parameter(Mandatory=$true)][string]$TargetAsar,
      [Parameter(Mandatory=$true)][int]$WaitPid,
      [Parameter(Mandatory=$true)][string]$ExecutablePath
    )
    $ErrorActionPreference = 'Stop'
    $root = Join-Path $env:LOCALAPPDATA 'BrawlReplayStudio\\updates'
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $log = Join-Path $root 'packaged-update.log'
    $stage = Join-Path $env:TEMP ('BRS-patch-' + [guid]::NewGuid().ToString('N'))
    $backup = "${TargetAsar}.rollback"
    function Write-Log([string]$m) { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $m" }
    try {
      Write-Log "Waiting for application process $WaitPid."
      for ($i=0; $i -lt 120; $i++) {
        if (-not (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 500
      }
      if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) { throw 'Application did not close in time.' }
      if (!(Test-Path -LiteralPath $ArchivePath -PathType Leaf)) { throw 'Update archive is missing.' }
      New-Item -ItemType Directory -Force -Path $stage | Out-Null
      Expand-Archive -LiteralPath $ArchivePath -DestinationPath $stage -Force
      $candidate = Join-Path $stage 'app.asar'
      if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { throw 'Update archive has no app.asar payload.' }
      $manifestPath = Join-Path $stage 'build-info.json'
      if (!(Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'Update build metadata is missing.' }
      $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
      if ($manifest.name -ne 'brawl-replay-studio' -or [int]$manifest.build -lt 1) { throw 'Update build metadata is invalid.' }
      if (Test-Path -LiteralPath $TargetAsar -PathType Leaf) { Copy-Item -LiteralPath $TargetAsar -Destination $backup -Force }
      try {
        Copy-Item -LiteralPath $candidate -Destination $TargetAsar -Force
        if ((Get-Item -LiteralPath $TargetAsar).Length -ne (Get-Item -LiteralPath $candidate).Length) { throw 'Installed app.asar size does not match the verified update payload.' }
      } catch {
        if (Test-Path -LiteralPath $backup -PathType Leaf) { Copy-Item -LiteralPath $backup -Destination $TargetAsar -Force }
        throw
      }
      Write-Log "Installed build $($manifest.build)."
      Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $ArchivePath -Force -ErrorAction SilentlyContinue
      Start-Process -FilePath $ExecutablePath
      Write-Log 'Application restarted.'
    } catch {
      Write-Log "UPDATE FAILED: $($_.Exception.Message)"
      if (Test-Path -LiteralPath $backup -PathType Leaf) {
        try { Copy-Item -LiteralPath $backup -Destination $TargetAsar -Force; Write-Log 'Rollback restored.' } catch { Write-Log "ROLLBACK FAILED: $($_.Exception.Message)" }
      }
      if (Test-Path -LiteralPath $ExecutablePath) { Start-Process -FilePath $ExecutablePath }
    } finally {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }`;
    await fs.promises.writeFile(updaterPath, updaterSource, 'utf8');
    const child = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', updaterPath,
      '-ArchivePath', archivePath,
      '-TargetAsar', path.join(process.resourcesPath, 'app.asar'),
      '-WaitPid', String(process.pid),
      '-ExecutablePath', app.getPath('exe')
    ], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', (error) => send('app:update-status', { state: 'error', message: `تعذر بدء مساعد التحديث: ${error.message}` }));
    child.unref();
    const message = `تم التحقق من تحديث البناء ${release.latestBuild || release.latestVersion}. سيُغلق التطبيق ويستبدل ملفه الداخلي ثم يعيد التشغيل.`;
    send('app:update-status', { state: 'installing', message });
    setTimeout(() => app.quit(), 500);
    return { status: 'installing', version: release.latestVersion, build: release.latestBuild || null, message };
  }

  const archivePath = path.join(updateDir, `BrawlReplayStudio-${release.latestVersion}.zip`);
  await fs.promises.writeFile(archivePath, buffer);
  const updaterScript = path.join(__dirname, 'apply-update.ps1');
  if (!fs.existsSync(updaterScript)) throw new Error('ملف تثبيت التحديث غير موجود داخل التطبيق.');
  const child = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', updaterScript,
    '-ArchivePath', archivePath, '-TargetDirectory', __dirname
  ], { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', (error) => send('app:update-status', { state: 'error', message: `تعذر بدء مثبت التحديث: ${error.message}` }));
  child.unref();
  send('app:update-status', { state: 'installing', message: `تم التحقق من التحديث ${release.latestVersion}. سيُغلق التطبيق ويُحدّث نفسه ثم يعيد التشغيل.` });
  setTimeout(() => app.quit(), 500);
  return { status: 'installing', version: release.latestVersion, message: 'سيُغلق التطبيق الآن لتطبيق التحديث.' };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#0b0e14',
    title: 'Brawl Replay Studio',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

ipcMain.handle('app:state', () => ({
  version: APP_VERSION,
  updateConfig: readUpdateConfig(),
  settings,
  library: scanReplays(),
  game: gameSnapshot(),
  assets: latestAssetIndex,
  movementEngine: { installed: fs.existsSync(path.join(ENGINE_REPO_DIR, 'tools', 'bh', 'harness.py')), directory: ENGINE_REPO_DIR }
}));

ipcMain.handle('library:choose-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'اختر مجلد BrawlhallaReplays',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  settings.replaysDir = result.filePaths[0];
  saveSettings();
  restartWatcher();
  return scanReplays();
});

ipcMain.handle('game:choose-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'اختر مجلد تثبيت Brawlhalla',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  settings.gameDir = result.filePaths[0];
  saveSettings();
  lastGameFingerprint = null;
  checkGameUpdate();
  await refreshAssetIndex();
  return gameSnapshot();
});

ipcMain.handle('export:choose-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'اختر مجلد حفظ الفيديوهات',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  settings.exportDir = result.filePaths[0];
  saveSettings();
  return settings.exportDir;
});

ipcMain.handle('app:update-configure', (_event, input) => configureUpdateRepository(input));
ipcMain.handle('app:update-check', async () => fetchLatestRelease());
ipcMain.handle('app:update-install', async () => downloadAndInstallUpdate());

ipcMain.handle('library:refresh', () => scanReplays());
ipcMain.handle('assets:scan', () => refreshAssetIndex());

ipcMain.handle('replay:open', async (_event, replayPath) => {
  if (typeof replayPath !== 'string' || !isReplayFile(replayPath)) {
    throw new Error('اختر ملفاً بامتداد .replay.');
  }
  const resolved = path.resolve(replayPath);
  const root = path.resolve(settings.replaysDir);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('الملف ليس داخل مجلد الريبلايات المحدد. غيّر المجلد أولاً.');
  }
  await waitForStableFile(resolved);
  const stat = fs.statSync(resolved);
  if (stat.size > 16 * 1024 * 1024) throw new Error('حجم الملف أكبر من حد الأمان (16 MB).');
  if (stat.size < 8) throw new Error('ملف Replay غير مكتمل أو فارغ.');
  const raw = fs.readFileSync(resolved);
  const replay = parseReplay(raw);
  return {
    file: { name: path.basename(resolved), path: resolved, size: stat.size, modifiedAt: stat.mtimeMs },
    replay: {
      version: replay.version,
      patch: replay.patch,
      durationMs: replay.duration_ms,
      durationSeconds: replay.duration_seconds,
      playerCount: replay.player_count,
      players: replay.entities.map((entity) => ({
        name: entity.name,
        heroId: entity.heroes?.[0]?.hero_id ?? null,
        bot: Boolean(entity.bot)
      })),
      playlist: replay.playlist || 'غير محدد',
      levelId: replay.level_id,
      inputCount: replay.input_count,
      results: replay.results,
      inputEvents: replay.input_count,
      formatStatus: 'metadata-and-inputs-only'
    }
  };
});

ipcMain.handle('replay:diagnose', async (_event, replayPath) => {
  if (typeof replayPath !== 'string' || !isReplayFile(replayPath)) {
    throw new Error('اختر ملفاً بامتداد .replay.');
  }
  const resolved = path.resolve(replayPath);
  const root = path.resolve(settings.replaysDir);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('الملف ليس داخل مجلد الريبلايات المحدد.');
  }
  await waitForStableFile(resolved);
  const stat = fs.statSync(resolved);
  if (stat.size > 16 * 1024 * 1024) throw new Error('حجم الملف أكبر من حد الأمان (16 MB).');
  const report = diagnoseReplay(fs.readFileSync(resolved));
  return {
    fileName: path.basename(resolved),
    report: JSON.stringify(report, null, 2)
  };
});

ipcMain.handle('shell:open-folder', async (_event, target) => {
  const allowed = [settings.replaysDir, settings.exportDir, settings.gameDir].filter(Boolean).map((p) => path.resolve(p));
  const resolved = path.resolve(String(target || ''));
  if (!allowed.includes(resolved)) throw new Error('المسار غير مسموح.');
  await fs.promises.mkdir(resolved, { recursive: true });
  return shell.openPath(resolved);
});


ipcMain.handle('engine:setup', async () => {
  const setupScript = path.join(__dirname, 'setup_local_engine_windows.bat');
  if (!fs.existsSync(setupScript)) throw new Error('ملف إعداد محرك الحركة غير موجود داخل الحزمة.');
  if (process.platform !== 'win32') throw new Error('إعداد المحرك التجريبي متاح على Windows فقط.');
  await new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/c', 'start', '', setupScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { ok: true, message: 'تم فتح أداة الإعداد. أكمل نافذة الأوامر ثم أعد تشغيل التطبيق.' };
});

ipcMain.handle('replay:simulate', async (_event, replayPath) => {
  if (typeof replayPath !== 'string' || !isReplayFile(replayPath)) {
    throw new Error('اختر ملفاً بامتداد .replay.');
  }
  const resolved = path.resolve(replayPath);
  const root = path.resolve(settings.replaysDir);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('الملف ليس داخل مجلد الريبلايات المحدد.');
  }
  if (!fs.existsSync(path.join(ENGINE_REPO_DIR, 'tools', 'bh', 'harness.py'))) {
    throw new Error('محرك الحركة التجريبي غير مثبت. شغّل setup_local_engine_windows.bat مرة واحدة.');
  }
  if (!settings.gameDir || !fs.existsSync(path.join(settings.gameDir, 'BrawlhallaAir.swf'))) {
    throw new Error('حدد مجلد تثبيت Brawlhalla قبل تشغيل معاينة الحركة.');
  }
  await waitForStableFile(resolved);
  const scriptPath = path.join(__dirname, 'engine', 'simulate_replay.py');
  try {
    const { stdout } = await execFileAsync('py', [
      '-3', scriptPath,
      '--repo', ENGINE_REPO_DIR,
      '--game', settings.gameDir,
      '--replay', resolved
    ], { windowsHide: true, timeout: 30 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 });
    const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
    const result = JSON.parse(lines[lines.length - 1]);
    if (!result.ok) throw new Error(result.message || 'تعذرت محاكاة Replay.');
    return result;
  } catch (error) {
    const output = String(error.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    if (output.length) {
      try {
        const result = JSON.parse(output[output.length - 1]);
        if (result.message) throw new Error(result.message);
      } catch (parseError) {
        if (parseError instanceof SyntaxError) { /* use the process error below */ }
        else throw parseError;
      }
    }
    if (error.code === 'ENOENT') throw new Error('لم يتم العثور على Python Launcher (py). ثبّت Python 3.10+ مع Python Launcher.');
    if (error.killed) throw new Error('تجاوزت المحاكاة المهلة المحددة.');
    throw error;
  }
});

ipcMain.handle('export:request', async () => ({
  ok: false,
  code: 'RENDERER_NOT_READY',
  message: 'لم يُدمج محرك محاكاة Brawlhalla ورسم الشخصيات بعد. لن نصدر فيديو وهمياً أو مشهداً تجريبياً بدلاً من المباراة.'
}));

app.whenReady().then(() => {
  loadSettings();
  createWindow();
  restartWatcher();
  checkGameUpdate();
  refreshAssetIndex();
  scanInterval = setInterval(announceLibraryChanges, 1800);
  gameInterval = setInterval(checkGameUpdate, 12000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  if (replayWatcher) { try { replayWatcher.close(); } catch {} }
  if (scanInterval) clearInterval(scanInterval);
  if (gameInterval) clearInterval(gameInterval);
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
