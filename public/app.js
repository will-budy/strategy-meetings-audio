const $ = id => document.getElementById(id);
const tokenKey = 'strategy-meetings-hf-token';
const jobsKey = 'strategy-meetings-active-jobs';
const speedKey = 'strategy-meetings-playback-speed';
const speeds = [1, 1.25, 1.5, 2, 0.75];
const savedSpeed = speeds.indexOf(Number(sessionStorage.getItem(speedKey)));
const state = { full: null, preview: null, boot: null, jobs: new Map(), recordings: [], playingId: null, prepareSeq: 0, speedIndex: savedSpeed < 0 ? 0 : savedSpeed };

function input(preview = false) {
  return { transcript: $('transcript').value, text: $('source').value || undefined, mode: $('mode').value, pronunciation: $('pronunciation').value, model: $('model').value, voice: $('voice').value, pace: Number($('pace').value), pauseMs: Number($('pause').value), preview };
}
async function call(url, payload, withToken = false) {
  const response = await fetch(url, { method: payload === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(withToken && sessionStorage.getItem(tokenKey) ? { 'X-Harness-Hf-Token': sessionStorage.getItem(tokenKey) } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed');
  return result;
}
function displayQuote(result, label) {
  const q = result.quote;
  return `${label}: ${q.words.toLocaleString()} words · about ${q.minutes} min · ${result.chunkCount} chunks · ${q.price ? 'estimated $' + q.price.usd.toFixed(4) + ' before credits' : 'provider price unavailable'}`;
}
function duration(seconds) {
  if (seconds == null) return 'duration unavailable';
  const n = Math.round(seconds);
  return `${Math.floor(n / 3600) ? Math.floor(n / 3600) + 'h ' : ''}${Math.floor(n % 3600 / 60)}m ${String(n % 60).padStart(2, '0')}s`;
}
function clockTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const n = Math.max(0, Math.floor(seconds));
  return `${Math.floor(n / 3600) ? Math.floor(n / 3600) + ':' + String(Math.floor(n % 3600 / 60)).padStart(2, '0') : Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
function playerDuration() {
  const audio = $('libraryPlayer');
  return Number.isFinite(audio.duration) ? audio.duration : state.recordings.find(r => r.id === state.playingId)?.durationSeconds || 0;
}
function updatePlayer() {
  const audio = $('libraryPlayer'), ready = Boolean(state.playingId), total = playerDuration();
  $('playPause').disabled = !ready;
  $('playPause').textContent = audio.paused ? '▶' : 'Ⅱ';
  $('playPause').setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  $('playerState').textContent = !ready ? 'READY' : audio.error ? 'ERROR' : audio.paused ? 'PAUSED' : 'PLAYING';
  const canSeek = ready && Number.isFinite(audio.duration) && audio.duration > 0;
  $('rewind').disabled = $('forward').disabled = $('seek').disabled = !canSeek;
  $('seek').max = String(total || 100);
  if (!$('seek').matches(':active')) $('seek').value = String(Math.min(audio.currentTime || 0, total || 100));
  $('elapsed').textContent = clockTime(audio.currentTime);
  $('remaining').textContent = clockTime(total);
  $('seek').style.setProperty('--progress', total ? `${Math.min(100, (audio.currentTime || 0) / total * 100)}%` : '0%');
}
function skip(seconds) {
  const audio = $('libraryPlayer'), total = playerDuration();
  if (!Number.isFinite(audio.duration) || !total) return;
  audio.currentTime = Math.max(0, Math.min(total, audio.currentTime + seconds));
  updatePlayer();
}
function renderTabs() {
  $('transcriptTabs').replaceChildren(...state.boot.transcripts.map(t => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t.name.replace('.md', '');
    button.className = t.name === $('transcript').value ? 'active' : '';
    button.setAttribute('aria-current', t.name === $('transcript').value ? 'page' : 'false');
    button.onclick = () => selectTranscript(t.name);
    return button;
  }));
}
function selectTranscript(name) {
  $('transcript').value = name;
  $('source').value = '';
  renderTabs();
  prepare().catch(e => $('status').textContent = e.message);
}
async function prepare() {
  const seq = ++state.prepareSeq, args = input();
  const [full, preview] = await Promise.all([call('/api/prepare', args), call('/api/prepare', { ...args, preview: true })]);
  if (seq !== state.prepareSeq) return;
  state.full = full; state.preview = preview;
  $('prepared').textContent = full.text;
  $('sourceHint').textContent = $('source').value.trim() ? 'Using pasted text for preview and full MP3. Choose a meeting or click “Use selected meeting transcript” to clear it.' : `Using the entire ${$('transcript').value} meeting transcript for the full MP3.`;
  $('count').textContent = `${full.quote.characters.toLocaleString()} characters to speak`;
  $('quote').textContent = displayQuote(preview, 'Preview') + '\n' + displayQuote(full, 'Full');
  $('generate').disabled = false;
}
function saveActiveJobs() {
  localStorage.setItem(jobsKey, JSON.stringify([...state.jobs.values()].filter(j => !['complete', 'failed', 'cancelled'].includes(j.status)).map(j => j.id)));
}
function renderJobs() {
  $('jobs').replaceChildren(...[...state.jobs.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(job => {
    const row = document.createElement('div'); row.className = 'job-row';
    const title = document.createElement('strong'); title.textContent = `${job.transcript === 'pasted text' ? 'Pasted text' : job.transcript} · ${job.preview ? 'preview' : 'full MP3'}`;
    const detail = document.createElement('p'); detail.textContent = `${job.status} · ${job.completed}/${job.total} chunks${job.error ? ' · ' + job.error : ''}`;
    row.append(title, detail);
    if (!['complete','failed','cancelled'].includes(job.status)) {
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel this job';
      cancel.onclick = () => call('/api/jobs/' + job.id + '/cancel', {}).catch(e => $('status').textContent = e.message);
      row.append(cancel);
    }
    return row;
  }));
}
function selectRecording(id) {
  const item = state.recordings.find(r => r.id === id);
  if (!item) return;
  if (state.playingId !== id) {
    state.playingId = id;
    $('libraryPlayer').src = item.url;
    $('libraryPlayer').load();
    $('libraryPlayer').playbackRate = speeds[state.speedIndex];
  }
  $('playingTitle').textContent = `${item.transcript === 'pasted text' ? 'Pasted transcript' : item.transcript.replace('.md', '') + ' meeting'} · ${item.model} · ${duration(item.durationSeconds)}`;
  $('libraryDownload').href = item.url;
  $('libraryDownload').download = `${item.transcript.replace('.md','')}-meeting.mp3`;
  $('libraryDownload').hidden = false;
  const index = state.recordings.findIndex(r => r.id === id);
  $('libraryCount').textContent = `${index + 1} / ${state.recordings.length} RECORDINGS`;
  $('libraryPrev').disabled = index <= 0;
  $('libraryNext').disabled = index >= state.recordings.length - 1;
  for (const button of $('libraryList').querySelectorAll('button')) {
    const selected = button.dataset.id === id;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-checked', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected) button.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
  }
  updatePlayer();
}
async function refreshLibrary() {
  const { recordings } = await call('/api/library');
  state.recordings = recordings;
  const list = $('libraryList'); list.className = 'library-list';
  list.replaceChildren(...recordings.map((r, index) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'recording-button'; button.dataset.id = r.id; button.setAttribute('role', 'radio');
    const preset = document.createElement('span'); preset.className = 'preset-number'; preset.textContent = `PRESET ${String(index + 1).padStart(2, '0')}`;
    const name = document.createElement('strong'); name.textContent = r.transcript === 'pasted text' ? 'Pasted transcript' : `${r.transcript.replace('.md', '')} meeting`;
    const details = document.createElement('span'); details.className = 'preset-details'; details.textContent = `${duration(r.durationSeconds)} · ${r.voice || r.model}`;
    button.append(preset, name, details);
    button.title = `${r.voice} · ${(r.bytes / 1048576).toFixed(1)} MB · ${new Date(r.createdAt).toLocaleString()}`;
    button.onclick = () => selectRecording(r.id);
    return button;
  }));
  if (!recordings.length) {
    const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'Completed full recordings will appear here.'; list.append(empty);
    $('libraryCount').textContent = '0 RECORDINGS';
    $('libraryPrev').disabled = $('libraryNext').disabled = true;
  } else selectRecording(recordings.some(r => r.id === state.playingId) ? state.playingId : recordings[0].id);
}
function stepRecording(offset) {
  const index = state.recordings.findIndex(r => r.id === state.playingId);
  const next = state.recordings[index + offset];
  if (next) selectRecording(next.id);
}
async function start(preview) {
  const args = input(preview);
  try {
    if ($('token').value.trim()) { sessionStorage.setItem(tokenKey, $('token').value.trim()); $('token').value = ''; }
    $('status').textContent = `Submitting ${preview ? 'preview' : 'full recording'} for ${args.transcript}…`;
    $('preview').disabled = $('generate').disabled = true;
    const job = await call('/api/jobs', args, true);
    state.jobs.set(job.id, job);
    renderJobs(); saveActiveJobs();
    $('status').textContent = `Started ${job.preview ? 'preview' : 'full recording'} for ${job.transcript}. You can switch transcripts or start another job.`;
    poll(job.id);
  } catch (error) { $('status').textContent = error.message; }
  finally { $('preview').disabled = $('generate').disabled = false; }
}
async function poll(id) {
  try {
    const job = await call('/api/jobs/' + id);
    state.jobs.set(id, job); renderJobs(); saveActiveJobs();
    if (job.status === 'complete') {
      if (job.preview) { $('previewPlayer').src = '/api/jobs/' + id + '/audio'; $('previewPlayer').hidden = false; }
      else await refreshLibrary();
    } else if (!['failed', 'cancelled'].includes(job.status)) setTimeout(() => poll(id), 1200);
  } catch (error) { $('status').textContent = `Could not refresh a job: ${error.message}`; }
}
function setVoices() {
  $('voice').replaceChildren(...state.boot.models[$('model').value].voices.map(v => {
    const option = document.createElement('option'); option.value = v; option.textContent = v === 'default' ? 'Default voice' : v; return option;
  }));
}
async function boot() {
  state.boot = await call('/api/bootstrap');
  $('transcript').replaceChildren(...state.boot.transcripts.map(t => { const o = document.createElement('option'); o.value = t.name; o.textContent = `${t.name.replace('.md','')} · ${t.characters.toLocaleString()} characters`; return o; }));
  renderTabs();
  $('model').replaceChildren(...Object.entries(state.boot.models).filter(([,m]) => m.status === 'enabled').map(([id,m]) => { const o = document.createElement('option'); o.value = id; o.textContent = m.label; return o; }));
  setVoices();
  $('models').replaceChildren(...Object.values(state.boot.models).map(m => { const d = document.createElement('div'); d.className = 'model' + (m.status === 'enabled' ? '' : ' disabled'); d.textContent = `${m.label} · ${m.language} · ${m.status}`; return d; }));
  $('tokenHint').textContent = state.boot.tokenConfigured ? 'Server HF_TOKEN is configured. A pasted token overrides it for that job.' : 'Saved only for this browser session; needs Inference Providers permission.';
  await Promise.all([prepare(), refreshLibrary()]);
  for (const id of JSON.parse(localStorage.getItem(jobsKey) || '[]')) if (/^[a-f0-9]{32}$/.test(id)) poll(id);
}
for (const id of ['source','mode','pronunciation','voice','pace','pause']) $(id).addEventListener('change', () => prepare().catch(e => $('status').textContent = e.message));
$('transcript').addEventListener('change', () => selectTranscript($('transcript').value));
$('clearSource').onclick = () => { $('source').value = ''; prepare().catch(e => $('status').textContent = e.message); };
$('model').addEventListener('change', () => { setVoices(); prepare().catch(e => $('status').textContent = e.message); });
$('prepare').onclick = () => prepare().catch(e => $('status').textContent = e.message);
$('preview').onclick = () => start(true);
$('generate').onclick = () => start(false);
$('refreshLibrary').onclick = () => refreshLibrary().catch(e => $('status').textContent = e.message);
$('libraryPrev').onclick = () => stepRecording(-1);
$('libraryNext').onclick = () => stepRecording(1);
$('libraryList').addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  stepRecording(event.key === 'ArrowLeft' ? -1 : 1);
  $('libraryList').querySelector('button.active')?.focus();
});
const libraryAudio = $('libraryPlayer');
for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended', 'error', 'seeking', 'seeked']) libraryAudio.addEventListener(event, updatePlayer);
$('playPause').onclick = async () => {
  try { if (libraryAudio.paused) await libraryAudio.play(); else libraryAudio.pause(); }
  catch { $('playerState').textContent = 'PLAYBACK ERROR'; }
  updatePlayer();
};
$('rewind').onclick = () => skip(-15);
$('forward').onclick = () => skip(30);
$('seek').addEventListener('input', () => { $('elapsed').textContent = clockTime(Number($('seek').value)); });
$('seek').addEventListener('change', () => { if (Number.isFinite(libraryAudio.duration)) libraryAudio.currentTime = Number($('seek').value); updatePlayer(); });
$('volume').addEventListener('input', () => { libraryAudio.volume = Number($('volume').value); });
$('speed').onclick = () => {
  state.speedIndex = (state.speedIndex + 1) % speeds.length;
  const rate = speeds[state.speedIndex];
  libraryAudio.playbackRate = rate;
  sessionStorage.setItem(speedKey, String(rate));
  $('speed').querySelector('strong').textContent = `${rate}×`;
  $('speed').setAttribute('aria-label', `Playback speed ${rate}×. Click to change`);
};
$('speed').querySelector('strong').textContent = `${speeds[state.speedIndex]}×`;
$('speed').setAttribute('aria-label', `Playback speed ${speeds[state.speedIndex]}×. Click to change`);
boot().catch(e => $('status').textContent = e.message);
