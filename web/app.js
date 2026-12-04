const $ = (id) => document.getElementById(id);
let library = { audio: [], video: [] };
let tracks = [];
let busy = false;
let loading = true;
let playing = null;
let resultPath = '';
let pollTimer;
let previousStatus = 'idle';
let appliedPaths = null;
let changingPaths = false;
const audio = $('audio-preview');
const video = $('video-preview');

function clock(seconds) {
  seconds = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + ':' : '') + String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '処理に失敗しました。');
  return data;
}
function settings() {
  return { tracks: tracks.map(({ name, enabled }) => ({ name, enabled })),
    video: $('video-select').value, fade: $('fade').value,
    filename: $('filename').value, folder: $('folder').value };
}
function save() {
  try { localStorage.setItem('tubemaker', JSON.stringify(settings())); } catch {}
  if (window.desktop) window.desktop.saveSettings(settings()).catch(() => {});
}
function selected() { return tracks.filter(track => track.enabled); }
function total() {
  const chosen = selected();
  return chosen.reduce((sum, item) => sum + item.duration, 0) - Math.max(0, chosen.length - 1) * Number($('fade').value);
}
function updateSummary() {
  const chosen = selected();
  const fade = Number($('fade').value);
  $('track-count').textContent = `${chosen.length} 曲`;
  $('total-duration').textContent = clock(total());
  $('total-detail').textContent = `${chosen.length} 曲 · ${Math.max(0, chosen.length - 1)} か所 × ${Number.isFinite(fade) ? fade : 0} 秒の重なり`;
  const invalid = !Number.isFinite(fade) || fade < 0 || fade > 30 || total() <= 0;
  const dirty = !appliedPaths || $('input-dir').value !== appliedPaths.input_dir || $('output-dir').value !== appliedPaths.output_dir;
  $('render').disabled = busy || loading || changingPaths || dirty || !chosen.length || !$('video-select').value || invalid;
  $('apply-paths').disabled = busy || loading || changingPaths || !dirty;
  $('reload').disabled = busy || loading || changingPaths || dirty;
  for (const id of ['input-dir', 'output-dir', 'choose-input', 'choose-output']) $(id).disabled = busy || loading || changingPaths;
  $('paths-status').textContent = dirty ? 'パスを変更しました。「パスを適用」で反映してください。' : '入力と出力を個別に指定できます。設定は次回起動時も復元します。';
  $('output-path').textContent = [$('output-dir').value.replace(/\/$/, ''), $('folder').value.trim(), $('filename').value.trim()].filter(Boolean).join('/');
}
function button(text, label, action, className = '') {
  const element = document.createElement('button');
  element.textContent = text; element.ariaLabel = label; element.title = label;
  element.className = className; element.addEventListener('click', action);
  return element;
}
function drawTracks() {
  $('tracks').replaceChildren();
  if (!tracks.length) {
    const empty = document.createElement('li'); empty.className = 'empty';
    empty.textContent = '入力フォルダに音源を置いて、再読み込みしてください。';
    $('tracks').append(empty);
  }
  let start = 0;
  let number = 0;
  for (const [index, track] of tracks.entries()) {
    const row = document.createElement('li');
    row.className = 'track' + (track.enabled ? '' : ' off') + (playing === track.name ? ' playing' : '');
    const check = document.createElement('input'); check.type = 'checkbox';
    check.checked = track.enabled; check.disabled = busy;
    check.ariaLabel = `${track.name} を使用`;
    check.addEventListener('change', () => { track.enabled = check.checked; drawTracks(); save(); });
    const order = document.createElement('span'); order.className = 'number';
    order.textContent = track.enabled ? String(++number).padStart(2, '0') : '—';
    const play = button(playing === track.name && !audio.paused ? 'Ⅱ' : '▶', `${track.name} を試聴`, () => {
      if (playing === track.name && !audio.paused) { audio.pause(); drawTracks(); return; }
      video.muted = true;
      if (playing !== track.name) { audio.src = track.url; playing = track.name; }
      $('now-playing').textContent = track.name;
      audio.play().catch(error => {
        if (error.name !== 'AbortError') notice('試聴できませんでした: ' + error.message);
      });
      drawTracks();
    }, 'play');
    const title = document.createElement('span'); title.className = 'track-name';
    title.textContent = track.name.replace(/\.[^.]+$/, '').replace(/^\d+[_\s.-]*/, ''); title.title = track.name;
    const time = document.createElement('span'); time.className = 'track-time';
    const position = document.createElement('span'); position.textContent = track.enabled ? clock(start) : '—';
    const length = document.createElement('small'); length.textContent = clock(track.duration);
    time.append(position, length);
    if (track.enabled) start += track.duration - Number($('fade').value);
    const controls = document.createElement('div'); controls.className = 'order';
    for (const [delta, symbol, text] of [[-1, '↑', '上へ'], [1, '↓', '下へ']]) {
      const move = button(symbol, `${track.name} を${text}`, () => {
        [tracks[index], tracks[index + delta]] = [tracks[index + delta], tracks[index]];
        drawTracks(); save();
      });
      move.disabled = busy || index + delta < 0 || index + delta >= tracks.length;
      controls.append(move);
    }
    row.append(check, order, play, title, time, controls); $('tracks').append(row);
  }
  updateSummary();
}
function setVideo() {
  const item = library.video.find(item => item.name === $('video-select').value);
  $('video-empty').hidden = Boolean(item);
  if (!item) { video.removeAttribute('src'); video.load(); $('video-meta').textContent = '動画なし'; return; }
  video.src = item.url; video.muted = true; video.loop = true;
  const [numerator, denominator] = (item.r_frame_rate || '0/1').split('/').map(Number);
  const fps = Math.round(numerator / denominator * 100) / 100;
  $('video-meta').textContent = `${item.width} × ${item.height} · ${fps} fps · ${clock(item.duration)}`;
  $('format-video').textContent = `${item.width} × ${item.height} · ${fps} fps`;
}
async function loadLibrary(initial = false, resetOrder = false) {
  loading = true; $('reload').disabled = true; updateSummary();
  try {
    let saved = resetOrder ? {} : settings();
    if (initial) {
      try { saved = window.desktop ? await window.desktop.loadSettings() : JSON.parse(localStorage.getItem('tubemaker') || '{}'); } catch { saved = {}; }
      for (const key of ['fade', 'filename', 'folder']) if (saved[key] !== undefined) $(key).value = saved[key];
    }
    library = await api('/api/library');
    const byName = new Map(library.audio.map(track => [track.name, { ...track, enabled: true }]));
    tracks = [];
    for (const old of saved.tracks || []) {
      if (byName.has(old.name)) { tracks.push({ ...byName.get(old.name), enabled: old.enabled !== false }); byName.delete(old.name); }
    }
    tracks.push(...byName.values());
    $('video-select').replaceChildren(...library.video.map(item => new Option(item.name, item.name)));
    if (library.video.some(item => item.name === saved.video)) $('video-select').value = saved.video;
    setVideo(); drawTracks(); notice(library.errors.join('\n'));
  } catch (error) { notice(error.message); }
  finally { loading = false; $('reload').disabled = busy; updateSummary(); }
}

async function applyPaths() {
  changingPaths = true; updateSummary(); notice();
  try {
    const previousInput = appliedPaths?.input_dir;
    appliedPaths = await api('/api/paths', { input_dir: $('input-dir').value.trim(), output_dir: $('output-dir').value.trim() });
    $('input-dir').value = appliedPaths.input_dir; $('output-dir').value = appliedPaths.output_dir;
    if (previousInput !== appliedPaths.input_dir) {
      audio.pause(); audio.removeAttribute('src'); audio.load(); playing = null;
      $('now-playing').textContent = '曲の ▶ ボタンで試聴できます';
      await loadLibrary(false, true);
      save();
    }
  } catch (error) { notice(error.message); }
  finally { changingPaths = false; updateSummary(); }
}

async function chooseDirectory(kind) {
  try {
    const selectedPath = await window.desktop.chooseDirectory(kind);
    if (!selectedPath) return;
    $(kind + '-dir').value = selectedPath;
    await applyPaths();
  } catch (error) { notice(error.message); }
}
function setBusy(value) {
  const changed = busy !== value;
  busy = value;
  for (const id of ['fade', 'filename', 'folder', 'video-select', 'reload', 'reset-order']) $(id).disabled = value;
  $('cancel').hidden = !value;
  if (changed) drawTracks();
  updateSummary();
}
async function poll() {
  clearTimeout(pollTimer);
  try {
    const job = await api('/api/job');
    setBusy(job.status === 'running');
    $('progress').value = job.progress;
    $('job-percent').textContent = job.status === 'running' || job.status === 'done' ? `${Math.floor(job.progress)}%` : '';
    $('job-status').textContent = ({ idle: 'READY', running: '書き出し中', done: 'COMPLETE', error: '書き出しエラー', cancelled: '中止済み' })[job.status];
    $('job-message').textContent = job.message;
    $('result').hidden = job.status !== 'done';
    if (job.status === 'done') {
      resultPath = job.path; $('result-path').textContent = job.path; $('chapters').value = job.chapters;
      $('download').download = job.filename;
    }
    if (previousStatus === 'running' && job.status !== 'running') $('cancel').disabled = false;
    previousStatus = job.status;
  } catch (error) {
    $('job-message').textContent = '接続を確認しています… ' + error.message;
  }
  pollTimer = setTimeout(poll, busy ? 600 : 2000);
}
$('reload').addEventListener('click', () => loadLibrary());
$('apply-paths').addEventListener('click', applyPaths);
for (const kind of ['input', 'output']) {
  $(kind + '-dir').addEventListener('input', updateSummary);
  $('choose-' + kind).addEventListener('click', () => chooseDirectory(kind));
}
$('reset-order').addEventListener('click', () => { tracks.sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true })); drawTracks(); save(); });
$('video-select').addEventListener('change', () => { setVideo(); updateSummary(); save(); });
for (const id of ['fade', 'filename', 'folder']) $(id).addEventListener('input', () => { drawTracks(); save(); });
audio.addEventListener('play', drawTracks); audio.addEventListener('pause', drawTracks);
$('render').addEventListener('click', async () => {
  notice(); save(); audio.pause(); setBusy(true);
  try {
    if (!$('filename').value.trim()) throw new Error('出力ファイル名を入力してください。');
    await api('/api/render', { tracks: selected().map(track => track.name), video: $('video-select').value,
      fade: Number($('fade').value), filename: $('filename').value.trim(), folder: $('folder').value.trim() });
    await poll();
  } catch (error) { notice(error.message); setBusy(false); }
});
$('cancel').addEventListener('click', async () => {
  $('cancel').disabled = true;
  try { await api('/api/cancel', {}); } catch (error) { notice(error.message); $('cancel').disabled = false; }
});
$('play-result').addEventListener('click', () => {
  audio.pause(); video.src = '/result?t=' + Date.now(); video.loop = false; video.muted = false;
  video.play().catch(error => notice(error.message)); video.scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('video-meta').textContent = '完成動画をプレビュー中';
});
$('copy-chapters').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('chapters').value); $('copy-chapters').textContent = 'コピーしました'; }
  catch { $('chapters').select(); notice('チャプター時刻を選択しました。⌘C でコピーできます。'); }
});
if (window.desktop) {
  $('choose-input').hidden = false; $('choose-output').hidden = false;
  $('download').hidden = true; $('reveal-result').hidden = false;
  $('reveal-result').addEventListener('click', () => window.desktop.revealResult(resultPath).catch(error => notice(error.message)));
}
async function initialize() {
  try {
    appliedPaths = await api('/api/paths');
    $('input-dir').value = appliedPaths.input_dir; $('output-dir').value = appliedPaths.output_dir;
    await loadLibrary(true);
  } catch (error) { notice(error.message); loading = false; updateSummary(); }
  poll();
}
initialize();
