'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  library: { directory: '', exists: false, files: [] },
  selectedPath: null,
  selectedReplay: null,
  duration: 0,
  start: 0,
  end: 0,
  camera: 'both',
  quality: '21',
  zoom: 1,
  pan: 0,
  toastTimer: null,
  initialized: false,
  autoOpeningPath: null,
  movementEngine: { installed: false },
  simulation: null,
  playhead: 0,
  playing: false,
  animationFrame: null,
  lastFrameAt: 0
};

function formatTime(seconds, milliseconds = false) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalMs = Math.round(seconds * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return milliseconds
    ? `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function renderAssetIndex(snapshot) {
  if (!snapshot) return;
  const status = snapshot.filesParsed > 0 ? 'تمت الفهرسة' : (snapshot.filesFound ? 'تحتاج مراجعة' : 'لم يُعثر على الموارد');
  $('assetStatus').textContent = status;
  $('assetFiles').textContent = snapshot.filesParsed == null ? '—' : `${snapshot.filesParsed}/${snapshot.filesFound}`;
  $('assetAnimations').textContent = Number(snapshot.animationCount || 0).toLocaleString('en-US');
  $('assetFrames').textContent = Number(snapshot.frameCount || 0).toLocaleString('en-US');
  $('assetMessage').textContent = snapshot.message || 'لم تصل نتيجة الفهرسة بعد.';
  $('assetSamples').textContent = snapshot.sampleAnimations?.length ? `أمثلة: ${snapshot.sampleAnimations.join(' · ')}` : '';
  const swf = snapshot.swf;
  const hash = swf?.mainAbcSha256;
  $('assetFingerprint').textContent = hash
    ? `Main ABC SHA-256: ${hash.slice(0, 24)}… · ${swf.knownBuild || 'build غير معروف'}`
    : (swf?.message || 'لم تُفحص بصمة كود اللعبة بعد.');
  $('assetFingerprint').title = hash || swf?.message || '';
  $('assetIndex').title = snapshot.animationDirectory || snapshot.gameDir || '';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showToast(message, type = '') {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast show ${type}`.trim();
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { toast.className = 'toast'; }, 3600);
}

function updateStatus(message, kind = 'muted') {
  const area = $('bottomStatus');
  area.replaceChildren();
  const dot = document.createElement('span');
  dot.className = `status-dot ${kind === 'good' ? '' : 'muted-dot'}`;
  const text = document.createElement('span');
  text.textContent = message;
  area.append(dot, text);
}

function renderLibrary(files = state.library.files) {
  const list = $('replayList');
  list.replaceChildren();
  $('replayCount').textContent = String(files.length);
  $('replayFolderPath').textContent = state.library.directory || '%USERPROFILE%\\BrawlhallaReplays';
  $('replayFolderPath').title = state.library.directory || '';
  $('lastScan').textContent = new Date().toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit' });

  if (!state.library.exists) {
    const empty = document.createElement('div');
    empty.className = 'empty-state compact-empty';
    empty.innerHTML = '<div class="empty-glyph">▣</div><strong>مجلد الريبلايات غير موجود</strong><span>حدد مجلد BrawlhallaReplays من جهازك.</span>';
    list.append(empty);
    return;
  }
  if (!files.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state compact-empty';
    empty.innerHTML = '<div class="empty-glyph">◫</div><strong>لا توجد ملفات بعد</strong><span>أكمل مباراة في Brawlhalla، وستظهر هنا تلقائياً.</span>';
    list.append(empty);
    return;
  }

  for (const file of files) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `replay-item${state.selectedPath === file.path ? ' selected' : ''}`;
    const symbol = document.createElement('span');
    symbol.className = 'file-symbol';
    symbol.textContent = 'REP';
    const info = document.createElement('span');
    info.className = 'file-info';
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    const meta = document.createElement('span');
    meta.className = 'file-meta';
    const date = new Date(file.modifiedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    meta.textContent = `${date}  ·  ${formatBytes(file.size)}`;
    info.append(name, meta);
    button.append(symbol, info);
    button.addEventListener('click', () => selectReplay(file));
    list.append(button);
  }
}

function stopPlayback() {
  state.playing = false;
  if (state.animationFrame) cancelAnimationFrame(state.animationFrame);
  state.animationFrame = null;
  $('playPause').textContent = '▶ تشغيل';
}

function traceAt(player, targetMs) {
  const rows = player?.trace || [];
  if (!rows.length) return null;
  let low = 0, high = rows.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid][0] < targetMs) low = mid + 1;
    else high = mid;
  }
  const next = rows[low];
  if (low === 0 || next[0] === targetMs) return { row: next, x: next[1], y: next[2] };
  const prev = rows[low - 1];
  const span = Math.max(1, next[0] - prev[0]);
  const t = Math.max(0, Math.min(1, (targetMs - prev[0]) / span));
  return { row: t < .5 ? prev : next, x: prev[1] + (next[1] - prev[1]) * t, y: prev[2] + (next[2] - prev[2]) * t };
}

function drawFighter(ctx, point, player, screen, scale, color) {
  if (!point) return;
  const x = screen.x, y = screen.y;
  const dir = point.row[4] ? -1 : 1;
  const airborne = Boolean(point.row[3]);
  const h = Math.max(25, 72 * scale);
  const w = Math.max(8, 25 * scale);
  ctx.save();
  ctx.translate(x, y);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 9;
  // Abstract proxy only: not the original Brawlhalla character art or animation.
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, 7 * scale);
  ctx.beginPath();
  ctx.moveTo(0, -h * .58);
  ctx.lineTo(0, -h * .25);
  ctx.moveTo(0, -h * .48);
  ctx.lineTo(dir * w * .9, -h * .35);
  ctx.moveTo(0, -h * .48);
  ctx.lineTo(-dir * w * .72, -h * .3);
  ctx.moveTo(0, -h * .25);
  ctx.lineTo(-w * .5, 0);
  ctx.moveTo(0, -h * .25);
  ctx.lineTo(w * .6, 0);
  ctx.stroke();
  ctx.fillStyle = '#101722';
  ctx.beginPath();
  ctx.arc(0, -h * .72, Math.max(6, h * .17), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, 3 * scale);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-w * .42, -h * .49, w * .84, h * .29, Math.max(3, 5 * scale));
  ctx.fill();
  if (airborne) {
    ctx.globalAlpha = .55;
    ctx.beginPath();
    ctx.ellipse(0, 5 * scale, w * .85, 4 * scale, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#f3f6fb';
  ctx.font = `600 ${Math.max(10, 12 * scale)}px Segoe UI, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(`${player.name} · ${player.hero}`, 0, -h * .98);
  ctx.restore();
}

function drawSimulation() {
  const sim = state.simulation;
  if (!sim) return;
  const canvas = $('simulationCanvas');
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const width = rect.width, height = rect.height;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bounds = sim.cameraBounds || [-700, -500, 700, 500];
  const stageLeft = Number(bounds[0]), stageTop = Number(bounds[1]);
  const stageWidth = Math.max(400, Number(bounds[2]) - stageLeft);
  const stageHeight = Math.max(250, Number(bounds[3]) - stageTop);
  const currentMs = (sim.traceStartMs || 0) + state.playhead * 1000;
  const points = sim.players.map((player) => ({ player, point: traceAt(player, currentMs) }));
  const active = points.filter((entry) => entry.point);
  let viewWidth = stageWidth, viewHeight = stageHeight;
  let centerX = stageLeft + stageWidth / 2, centerY = stageTop + stageHeight / 2;
  if (state.camera === 'p1' || state.camera === 'p2') {
    const target = points[state.camera === 'p1' ? 0 : 1]?.point;
    if (target) { centerX = target.x; centerY = target.y - 30; }
    viewWidth = Math.min(stageWidth, 700 / Math.max(.75, state.zoom));
    viewHeight = viewWidth * height / width;
  } else if (state.camera === 'both' && active.length) {
    const minX = Math.min(...active.map((entry) => entry.point.x));
    const maxX = Math.max(...active.map((entry) => entry.point.x));
    const minY = Math.min(...active.map((entry) => entry.point.y));
    const maxY = Math.max(...active.map((entry) => entry.point.y));
    centerX = (minX + maxX) / 2;
    centerY = (minY + maxY) / 2 - 20;
    viewWidth = Math.max(560, (maxX - minX) + 520) / Math.max(.75, state.zoom);
    viewWidth = Math.min(stageWidth, viewWidth);
    viewHeight = viewWidth * height / width;
    if (viewHeight > stageHeight) { viewHeight = stageHeight; viewWidth = viewHeight * width / height; }
  } else if (state.camera === 'manual') {
    viewWidth = stageWidth / state.zoom;
    viewHeight = stageHeight / state.zoom;
    centerX += state.pan * stageWidth * .004;
  }
  viewWidth = Math.max(250, viewWidth);
  viewHeight = Math.max(180, viewHeight);
  const viewLeft = centerX - viewWidth / 2;
  const viewTop = centerY - viewHeight / 2;
  const scale = Math.min(width / viewWidth, height / viewHeight);
  const offsetX = (width - viewWidth * scale) / 2 - viewLeft * scale;
  const offsetY = (height - viewHeight * scale) / 2 - viewTop * scale;
  const P = (x, y) => ({ x: offsetX + x * scale, y: offsetY + y * scale });
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, '#111a28'); bg.addColorStop(1, '#090f17');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.strokeStyle = 'rgba(112,133,165,.12)'; ctx.lineWidth = 1;
  const gridStep = 80 * scale;
  if (gridStep > 18) {
    for (let x = (offsetX % gridStep); x < width; x += gridStep) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = (offsetY % gridStep); y < height; y += gridStep) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
  }
  for (const line of (sim.map?.lines || [])) {
    if (line.length < 5) continue;
    const a = P(Number(line[1]), Number(line[2]));
    const b = P(Number(line[3]), Number(line[4]));
    const soft = String(line[0]).toLowerCase().includes('soft');
    ctx.strokeStyle = soft ? '#8fca8c' : '#d9e2f0';
    ctx.lineWidth = soft ? 2 : 3;
    ctx.setLineDash(soft ? [8, 6] : []);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.fillStyle = '#7fa7ff';
  for (const spawn of (sim.map?.respawns || [])) {
    if (!spawn || spawn.length < 2) continue;
    const pt = P(Number(spawn[0]), Number(spawn[1]));
    ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2); ctx.fill();
  }
  const colors = ['#62d6f5', '#ffbd72'];
  for (let i = 0; i < points.length; i += 1) {
    const entry = points[i];
    if (!entry.point) continue;
    drawFighter(ctx, entry.point, entry.player, P(entry.point.x, entry.point.y), scale, colors[i % colors.length]);
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(230,238,249,.68)';
  ctx.font = '10px Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`${sim.map?.name || 'Brawlhalla stage'} · ${formatTime(state.playhead, true)}`, width - 10, height - 9);
}

function setSimulation(sim) {
  stopPlayback();
  state.simulation = sim;
  state.playhead = 0;
  $('simulationCanvas').hidden = false;
  $('simulationBadge').hidden = false;
  $('stageContent').hidden = true;
  $('playbackControls').hidden = false;
  $('playhead').max = String(Math.max(.016, (sim.durationMs || state.duration * 1000) / 1000));
  $('playhead').value = '0';
  $('playheadTime').textContent = formatTime(0, true);
  $('simulationBadge').textContent = 'محاكاة بحثية تقريبية · 11.00 · ليست حركة أصلية';
  $('cameraHint').textContent = 'الكاميرا تتحكم في مشهد الحركة التقديري. الشخصيات المعروضة أشكال مؤقتة وليست رسومات Brawlhalla الأصلية.';
  drawSimulation();
}

function playbackTick(now) {
  if (!state.playing) return;
  if (!state.lastFrameAt) state.lastFrameAt = now;
  const delta = Math.min(100, now - state.lastFrameAt);
  state.lastFrameAt = now;
  state.playhead += delta / 1000;
  const max = Number($('playhead').max) || state.duration;
  if (state.playhead >= max) { state.playhead = max; stopPlayback(); }
  $('playhead').value = String(state.playhead);
  $('playheadTime').textContent = formatTime(state.playhead, true);
  drawSimulation();
  if (state.playing) state.animationFrame = requestAnimationFrame(playbackTick);
}

function setEmptyMatch() {
  stopPlayback();
  state.simulation = null;
  state.playhead = 0;
  $('simulationCanvas').hidden = true;
  $('simulationBadge').hidden = true;
  $('playbackControls').hidden = true;
  $('stageContent').hidden = false;
  state.selectedReplay = null;
  state.duration = 0;
  state.start = 0;
  state.end = 0;
  $('previewSub').textContent = 'اختر Replay من المكتبة لقراءة بياناته محلياً';
  $('matchPatch').textContent = '—';
  $('matchDuration').textContent = '—';
  $('matchPlayers').textContent = '—';
  $('matchMap').textContent = '—';
  $('clipDuration').textContent = '—';
  $('timelineEmpty').hidden = false;
  $('timelineEditor').classList.add('disabled');
  $('timelineEditor').hidden = true;
  $('rangeStart').disabled = true;
  $('rangeEnd').disabled = true;
  $('startValue').value = '00:00.000';
  $('endValue').value = '00:00.000';
  $('stagePlaceholder').classList.remove('has-replay');
  $('stagePlaceholder').querySelector('.stage-title').textContent = 'جاهز لملف المباراة';
  $('stagePlaceholder').querySelector('.stage-description').textContent = 'سيظهر عرض الحركة التجريبي هنا عندما تتوفر صيغة متوافقة ومحرك محلي.';
  $('stagePlaceholder').querySelector('.stage-note').textContent = 'المحرك التجريبي محدود بإصدار 11.00 ومباريات 1v1 ولا يضمن تطابق الحركة مع اللعبة الأصلية.';
}

async function selectReplay(file) {
  $('diagnoseReplayButton')?.remove();
  // Never leave a previous match visible while a new file is being inspected.
  stopPlayback();
  state.simulation = null;
  state.playhead = 0;
  $('simulationCanvas').hidden = true;
  $('simulationBadge').hidden = true;
  $('playbackControls').hidden = true;
  $('stageContent').hidden = false;
  state.selectedPath = file.path;
  renderLibrary();
  updateStatus(`جارٍ قراءة ${file.name} محلياً…`);
  try {
    const result = await window.brs.openReplay(file.path);
    state.selectedReplay = result;
    const replay = result.replay;
    state.duration = Math.max(0, replay.durationSeconds || 0);
    state.start = 0;
    state.end = state.duration;

    $('previewSub').textContent = result.file.name;
    $('matchPatch').textContent = `${replay.patch} · format ${replay.version}`;
    $('matchDuration').textContent = formatTime(state.duration);
    $('matchPlayers').textContent = `${replay.playerCount} لاعب`;
    $('matchMap').textContent = replay.levelId == null ? 'غير معروف' : `Map ID ${replay.levelId}`;
    $('stagePlaceholder').querySelector('.stage-title').textContent = 'تمت قراءة ملف المباراة';
    $('stagePlaceholder').querySelector('.stage-description').textContent = `تمت قراءة ${replay.inputCount.toLocaleString('en-US')} تغيير إدخال محلياً. جاري فحص محرك الحركة البحثي.`;
    $('stagePlaceholder').querySelector('.stage-note').textContent = 'المحاكاة المتاحة تقريبية ومحدودة بإصدار 11.00 ومباريات 1v1 فقط.';
    $('timelineEmpty').hidden = true;
    $('timelineEditor').hidden = false;
    $('timelineEditor').classList.remove('disabled');
    $('rangeStart').disabled = false;
    $('rangeEnd').disabled = false;
    $('rangeStart').min = '0';
    $('rangeEnd').min = '0';
    $('rangeStart').max = String(Math.max(state.duration, 0.016));
    $('rangeEnd').max = String(Math.max(state.duration, 0.016));
    $('rangeStart').step = '0.016';
    $('rangeEnd').step = '0.016';
    $('rangeStart').value = '0';
    $('rangeEnd').value = String(state.duration);
    updateTimeline();
    updateStatus('تمت قراءة Replay محلياً. لا يتم إرسال الملف إلى الإنترنت.', 'good');
    showToast(`تمت قراءة ${file.name} محلياً`);
    if (state.movementEngine?.installed) {
      updateStatus('جارٍ تشغيل محاكي الحركة البحثي محلياً…');
      try {
        const simulation = await window.brs.simulateReplay(file.path);
        setSimulation(simulation);
        $('stagePlaceholder').classList.add('has-replay');
        $('stagePlaceholder').querySelector('.stage-title').textContent = 'معاينة حركة تجريبية';
        $('stagePlaceholder').querySelector('.stage-description').textContent = simulation.warnings?.join(' ') || 'هذه محاكاة بحثية تقريبية وليست إعادة تشغيل مطابقة.';
        updateStatus('اكتملت محاكاة الحركة التقريبية محلياً. قد تختلف المواقع عن المباراة الأصلية.', 'good');
      } catch (simulationError) {
        $('stagePlaceholder').querySelector('.stage-title').textContent = 'تمت قراءة الملف، لكن المحاكاة لم تعمل';
        $('stagePlaceholder').querySelector('.stage-description').textContent = simulationError.message;
        $('stagePlaceholder').querySelector('.stage-note').textContent = 'غالباً يحتاج الريبلاي وملفات اللعبة إلى إصدار 11.00 المدعوم في هذه التجربة.';
        updateStatus('لم تتوفر محاكاة متوافقة لهذا Replay.', 'muted');
        showToast(simulationError.message, 'error');
      }
    } else {
      $('stagePlaceholder').querySelector('.stage-description').textContent = 'تمت قراءة البيانات. لتجربة مواقع اللاعبين التقريبية، ثبّت محرك الحركة من الزر في لوحة التوافق.';
      updateStatus('تمت قراءة Replay محلياً. محرك الحركة التجريبي غير مثبت.', 'good');
    }
  } catch (error) {
    setEmptyMatch();
    updateStatus('تعذرت قراءة هذا الملف بصيغة المحوّل المحلي الحالي.', 'muted');
    showToast(error.message || 'تعذرت قراءة Replay.', 'error');
    const diagnoseButton = document.createElement('button');
    diagnoseButton.id = 'diagnoseReplayButton';
    diagnoseButton.type = 'button';
    diagnoseButton.className = 'button button-secondary';
    diagnoseButton.textContent = 'إنشاء تقرير تشخيص محلي';
    diagnoseButton.addEventListener('click', async () => {
      diagnoseButton.disabled = true;
      diagnoseButton.textContent = 'جارٍ فحص الملف محلياً…';
      try {
        const result = await window.brs.diagnoseReplay(file.path);
        const report = [
          'Brawl Replay Studio local diagnostic',
          'File: ' + result.fileName,
          'App version: ' + $('versionTag').textContent,
          result.report
        ].join('\\n');
        try {
          await navigator.clipboard.writeText(report);
          showToast('تم نسخ تقرير التشخيص. أرسله هنا كنص.', 'good');
        } catch {
          window.prompt('انسخ تقرير التشخيص التالي وأرسله هنا:', report);
        }
      } catch (diagnosticError) {
        showToast('فشل الفحص المحلي: ' + diagnosticError.message, 'error');
      } finally {
        diagnoseButton.disabled = false;
        diagnoseButton.textContent = 'إنشاء تقرير تشخيص محلي';
      }
    });
    $('stageContent').append(diagnoseButton);
  }
}

function updateTimeline() {
  const duration = state.duration;
  const start = state.start;
  const end = state.end;
  $('rangeStart').value = String(start);
  $('rangeEnd').value = String(end);
  const left = duration > 0 ? (start / duration) * 100 : 0;
  const right = duration > 0 ? (end / duration) * 100 : 100;
  $('rangeSelected').style.left = `${left}%`;
  $('rangeSelected').style.width = `${Math.max(0, right - left)}%`;
  $('startCaption').textContent = `IN · ${formatTime(start)}`;
  $('endCaption').textContent = `OUT · ${formatTime(end)}`;
  $('startValue').value = formatTime(start, true);
  $('endValue').value = formatTime(end, true);
  $('clipDuration').textContent = formatTime(Math.max(0, end - start), true);
  $('rulerStart').textContent = '00:00';
  $('rulerQuarter').textContent = formatTime(duration * .25);
  $('rulerMiddle').textContent = formatTime(duration * .5);
  $('rulerThreeQuarter').textContent = formatTime(duration * .75);
  $('rulerEnd').textContent = formatTime(duration);
}

$('rangeStart').addEventListener('input', (event) => {
  const proposed = Number(event.target.value);
  state.start = Math.min(proposed, Math.max(0, state.end - .25));
  updateTimeline();
});
$('rangeEnd').addEventListener('input', (event) => {
  const proposed = Number(event.target.value);
  state.end = Math.max(proposed, Math.min(state.duration, state.start + .25));
  updateTimeline();
});
$('setStartZero').addEventListener('click', () => { state.start = 0; updateTimeline(); });
$('setEndFull').addEventListener('click', () => { state.end = state.duration; updateTimeline(); });

$('cameraOptions').addEventListener('click', (event) => {
  const button = event.target.closest('[data-camera]');
  if (!button) return;
  state.camera = button.dataset.camera;
  document.querySelectorAll('.camera-option').forEach((item) => item.classList.toggle('active', item === button));
  $('cameraTuning').style.opacity = state.camera === 'manual' ? '1' : '.62';
  drawSimulation();
});
$('zoomSlider').addEventListener('input', (event) => {
  state.zoom = Number(event.target.value);
  $('zoomValue').textContent = `${state.zoom.toFixed(1)}×`;
  drawSimulation();
});
$('panSlider').addEventListener('input', (event) => {
  state.pan = Number(event.target.value);
  $('panValue').textContent = String(state.pan);
  drawSimulation();
});
$('playPause').addEventListener('click', () => {
  if (!state.simulation) return;
  if (state.playing) { stopPlayback(); return; }
  if (state.playhead >= Number($('playhead').max)) state.playhead = 0;
  state.playing = true;
  state.lastFrameAt = 0;
  $('playPause').textContent = 'Ⅱ إيقاف مؤقت';
  state.animationFrame = requestAnimationFrame(playbackTick);
});
$('playhead').addEventListener('input', (event) => {
  state.playhead = Number(event.target.value);
  $('playheadTime').textContent = formatTime(state.playhead, true);
  drawSimulation();
});
window.addEventListener('resize', () => drawSimulation());

$('qualityOptions').addEventListener('click', (event) => {
  const button = event.target.closest('[data-quality]');
  if (!button) return;
  state.quality = button.dataset.quality;
  document.querySelectorAll('.quality-option').forEach((item) => item.classList.toggle('active', item === button));
});

$('changeReplayFolder').addEventListener('click', async () => {
  const result = await window.brs.chooseReplayFolder();
  if (result) {
    state.library = result;
    state.selectedPath = null;
    setEmptyMatch();
    renderLibrary();
    showToast('تم تحديث مجلد الريبلايات.');
  }
});
$('refreshLibrary').addEventListener('click', async () => {
  state.library = await window.brs.refreshLibrary();
  renderLibrary();
  showToast('تم تحديث المكتبة.');
});
$('openReplayFolder').addEventListener('click', async () => {
  try { await window.brs.openFolder(state.library.directory); }
  catch (error) { showToast(error.message, 'error'); }
});
$('setupMovementEngine').addEventListener('click', async () => {
  try {
    const result = await window.brs.setupMovementEngine();
    showToast(result.message || 'تم فتح أداة الإعداد.');
    $('movementEngineStatus').textContent = 'أكمل نافذة الإعداد ثم أعد تشغيل التطبيق لتفعيل المحرك.';
  } catch (error) {
    showToast(error.message, 'error');
  }
});

$('changeGameFolder').addEventListener('click', async () => {
  const result = await window.brs.chooseGameFolder();
  if (result) {
    $('gameFolderPath').textContent = result.directory;
    $('gameStatus').textContent = result.fingerprint ? 'تم رصد ملفات اللعبة.' : 'لم يتم العثور على ملفات اللعبة الأساسية.';
    showToast('تم تحديث مسار اللعبة.');
  }
});
$('changeExportFolder').addEventListener('click', async () => {
  const result = await window.brs.chooseExportFolder();
  if (result) $('exportFolderPath').textContent = result;
});
$('rescanAssets').addEventListener('click', async () => {
  $('assetStatus').textContent = 'جارٍ الفحص…';
  try {
    const snapshot = await window.brs.scanAssets();
    renderAssetIndex(snapshot);
    showToast(snapshot.message || 'اكتمل فحص موارد اللعبة.');
  } catch (error) {
    showToast(`تعذرت فهرسة الموارد: ${error.message}`, 'error');
  }
});

$('checkUpdates').addEventListener('click', async () => {
  const button = $('checkUpdates');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'جارٍ فحص التحديثات…';
  try {
    let result = await window.brs.checkUpdates();
    if (result.status === 'not-configured') {
      const repository = window.prompt(
        'لربط تحديثات التطبيق مرة واحدة، أدخل رابط مستودع GitHub العام بصيغة:\nOWNER/REPO\n\nمثال: myname/BrawlReplayStudio\n\nلا تستخدم مستودع الريبلايات الخاص هنا.',
        ''
      );
      if (!repository) return;
      await window.brs.configureUpdateRepository(repository);
      button.textContent = 'جارٍ الاتصال بـ GitHub…';
      result = await window.brs.checkUpdates();
    }
    if (result.status === 'up-to-date') {
      showToast(`أنت على أحدث نسخة: v${result.currentVersion}.`);
      return;
    }
    if (result.status === 'available') {
      const notes = result.notes ? `\n\nملاحظات الإصدار:\n${result.notes.slice(0, 900)}` : '';
      const confirmed = window.confirm(`يتوفر تحديث v${result.latestVersion}.\nالإصدار الحالي: v${result.currentVersion}.${notes}\n\nهل تريد تنزيله وتثبيته الآن؟`);
      if (!confirmed) return;
      button.textContent = 'جارٍ تنزيل التحديث…';
      const installed = await window.brs.installUpdate();
      if (installed.status === 'installing') {
        button.textContent = 'جارٍ تطبيق التحديث…';
        showToast(installed.message || 'سيُعاد تشغيل التطبيق بعد التحديث.');
      } else if (installed.status === 'installer-opened') {
        showToast(installed.message || 'اتبع خطوات مثبت Windows لإكمال التحديث.');
      }
      return;
    }
    showToast(result.message || 'لم يتم العثور على تحديث.', 'error');
  } catch (error) {
    showToast(`تعذر تحديث التطبيق: ${error.message}`, 'error');
  } finally {
    if (button.textContent !== 'جارٍ تطبيق التحديث…') {
      button.disabled = false;
      button.textContent = original;
    }
  }
});
window.brs.onUpdateStatus((status) => {
  if (status.state === 'error') showToast(status.message || 'تعذر تطبيق التحديث.', 'error');
  else if (status.state === 'downloading') {
    const button = $('checkUpdates');
    if (status.percent != null) button.textContent = `تنزيل التحديث ${status.percent}%`;
    else button.textContent = status.message || 'جارٍ تنزيل التحديث…';
  } else if (status.message) showToast(status.message);
});

$('exportButton').addEventListener('click', async () => {
  const result = await window.brs.requestExport();
  showToast(result.message, 'error');
});

window.brs.onLibraryChanged((snapshot) => {
  state.library = snapshot;
  renderLibrary();
  if (state.initialized && snapshot.added?.length) {
    const newest = [...snapshot.added].sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
    if (newest && newest.path !== state.selectedPath && newest.path !== state.autoOpeningPath) {
      state.autoOpeningPath = newest.path;
      selectReplay(newest).finally(() => { state.autoOpeningPath = null; });
    }
  }
  if (snapshot.added?.length) {
    const count = snapshot.added.length;
    showToast(count === 1 ? `تم اكتشاف Replay جديدة: ${snapshot.added[0].name}` : `تم اكتشاف ${count} ملفات Replay جديدة.`);
    updateStatus('تم اكتشاف ملفات جديدة في مجلد BrawlhallaReplays.', 'good');
  }
});
window.brs.onGameStatus((snapshot) => {
  if (snapshot.directory) $('gameFolderPath').textContent = snapshot.directory;
  $('gameStatus').textContent = snapshot.message;
  if (snapshot.changed) {
    $('compatNote').textContent = 'تغيرت ملفات اللعبة منذ آخر فحص. قد تحتاج صيغة الملف أو بيانات اللعبة إلى محوّل جديد؛ لم يتم افتراض التوافق.';
    showToast('تم اكتشاف تغيير في ملفات Brawlhalla. راجع التوافق قبل الاعتماد على النتائج.', 'error');
  }
});
window.brs.onAssetsStatus((snapshot) => {
  renderAssetIndex(snapshot);
  if (snapshot.filesParsed > 0) updateStatus('تم فهرسة ملفات الأنيميشن المحلية. هذا لا يعني أن تشغيل Replay أصبح جاهزاً.', 'good');
});
window.brs.onNotice((notice) => showToast(notice.message, notice.type === 'error' ? 'error' : ''));

(async function init() {
  try {
    const result = await window.brs.getState();
    $('versionTag').textContent = `v${result.version}`;
    if (!result.updateConfig?.configured) $('checkUpdates').title = 'اضغط هنا لربط مستودع تحديثات التطبيق مرة واحدة.';
    state.library = result.library;
    state.movementEngine = result.movementEngine || { installed: false };
    $('movementEngineStatus').textContent = state.movementEngine.installed
      ? `المحرك مثبت: ${state.movementEngine.directory}`
      : 'محرك الحركة غير مثبت بعد. يتطلب Python 3.10+ واتصالاً لمرة واحدة لتنزيل مصدر البحث المفتوح.';
    renderLibrary();
    $('exportFolderPath').textContent = result.settings.exportDir;
    $('gameFolderPath').textContent = result.game.directory || 'لم يتم العثور على مجلد اللعبة';
    $('gameStatus').textContent = result.game.fingerprint ? 'تم رصد ملفات اللعبة.' : 'حدد مجلد تثبيت اللعبة للتحقق من تحديثاتها.';
    if (result.assets) renderAssetIndex(result.assets);
    updateStatus('تطبيق سطح مكتب محلي: لا يوجد API ولا رفع للملفات.', 'good');
    state.initialized = true;
    window.brs.scanAssets().then(renderAssetIndex).catch((error) => {
      $('assetMessage').textContent = `تعذر فحص الموارد: ${error.message}`;
    });
    if (state.library.files?.length) {
      const newest = [...state.library.files].sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
      if (newest) await selectReplay(newest);
    }
  } catch (error) {
    showToast(`تعذر بدء التطبيق: ${error.message}`, 'error');
  }
})();
