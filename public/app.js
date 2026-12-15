const $ = id => document.getElementById(id);
const key = 'strategy-meetings-hf-token';
const state = { full: null, preview: null, job: null, boot: null };
function input(preview = false) {
  return { transcript: $('transcript').value, text: $('source').value || undefined, mode: $('mode').value, pronunciation: $('pronunciation').value, model: $('model').value, voice: $('voice').value, pace: Number($('pace').value), pauseMs: Number($('pause').value), preview };
}
async function call(url, body, token = false) {
  const response = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && sessionStorage.getItem(key) ? { 'X-Harness-Hf-Token': sessionStorage.getItem(key) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function displayQuote(result, label) {
  const q = result.quote;
  return `${label}: ${q.words.toLocaleString()} words · about ${q.minutes} min · ${result.chunkCount} chunks · ${q.price ? 'estimated $' + q.price.usd.toFixed(4) + ' before credits' : 'provider price unavailable'}`;
}
async function prepare() {
  $('status').textContent = '';
  $('player').pause(); $('player').removeAttribute('src'); $('player').hidden = true;
  $('download').hidden = true;
  const full = await call('/api/prepare', input());
  const preview = await call('/api/prepare', input(true));
  state.full = full; state.preview = preview;
  $('prepared').textContent = full.text;
  $('sourceHint').textContent = $('source').value.trim() ? 'Using pasted text for preview and full MP3. Choose a meeting or click “Use selected meeting transcript” to clear it.' : `Using the entire ${$('transcript').value} meeting transcript for the full MP3.`;
  $('count').textContent = `${full.quote.characters.toLocaleString()} characters to speak`;
  $('quote').textContent = displayQuote(preview, 'Preview') + '\n' + displayQuote(full, 'Full');
  $('generate').disabled = false;
}
async function start(preview) {
  try {
    const args = input(preview);
    if (!preview && !state.full) await prepare();
    if ($('token').value.trim()) { sessionStorage.setItem(key, $('token').value.trim()); $('token').value = ''; }
    $('status').textContent = 'Submitting…';
    $('preview').disabled = $('generate').disabled = true;
    const job = await call('/api/jobs', args, true);
    state.job = job.id;
    $('cancel').hidden = false;
    localStorage.setItem('strategy-meetings-last-job', job.id);
    poll(job.id);
  } catch (error) { $('status').textContent = error.message; $('preview').disabled = false; $('generate').disabled = false; }
}
async function poll(id) {
  try {
    const job = await call('/api/jobs/' + id);
    $('status').textContent = `${job.status} · ${job.completed}/${job.total} chunks${job.error ? ' · ' + job.error : ''}`;
    if (job.status === 'complete') {
      $('cancel').hidden = true;
      const url = '/api/jobs/' + id + '/audio';
      $('player').src = url; $('player').hidden = false;
      $('download').href = url; $('download').hidden = false;
      $('preview').disabled = false; $('generate').disabled = false;
    } else if (['failed', 'cancelled'].includes(job.status)) {
      $('cancel').hidden = true;
      $('preview').disabled = false; $('generate').disabled = false;
    } else setTimeout(() => poll(id), 1200);
  } catch (error) { $('status').textContent = error.message; }
}
async function boot() {
  state.boot = await call('/api/bootstrap');
  $('transcript').replaceChildren(...state.boot.transcripts.map(t => { const o = document.createElement('option'); o.value = t.name; o.textContent = `${t.name.replace('.md','')} · ${t.characters.toLocaleString()} characters`; return o; }));
  $('model').replaceChildren(...Object.entries(state.boot.models).filter(([,m]) => m.status === 'enabled').map(([id,m]) => { const o = document.createElement('option'); o.value=id; o.textContent=m.label; return o; }));
  setVoices();
  $('models').replaceChildren(...Object.entries(state.boot.models).map(([id, m]) => { const d = document.createElement('div'); d.className = 'model' + (m.status === 'enabled' ? '' : ' disabled'); d.textContent = `${m.label} · ${m.language} · ${m.status}`; return d; }));
  $('tokenHint').textContent = state.boot.tokenConfigured ? 'Server HF_TOKEN is configured. A pasted token overrides it for this job.' : 'Saved only for this browser session; needs Inference Providers permission.';
  await prepare();
  const last = localStorage.getItem('strategy-meetings-last-job');
  if (last) poll(last);
}
function setVoices() {
  $('voice').replaceChildren(...state.boot.models[$('model').value].voices.map(v => { const o=document.createElement('option'); o.value=v; o.textContent=v === 'default' ? 'Default voice' : v; return o; }));
}
for (const id of ['source','mode','pronunciation','voice','pace','pause']) $(id).addEventListener('change', () => { state.full = state.preview = null; prepare().catch(e => $('status').textContent=e.message); });
$('transcript').addEventListener('change', () => { $('source').value = ''; state.full = state.preview = null; prepare().catch(e => $('status').textContent=e.message); });
$('clearSource').onclick = () => { $('source').value = ''; prepare().catch(e => $('status').textContent=e.message); };
$('model').addEventListener('change', () => { setVoices(); prepare().catch(e => $('status').textContent=e.message); });
$('prepare').onclick = () => prepare().catch(e => $('status').textContent = e.message);
$('preview').onclick = () => start(true);
$('generate').onclick = () => start(false);
$('cancel').onclick = async () => { if (state.job) await call('/api/jobs/' + state.job + '/cancel', {}); };
boot().catch(e => $('status').textContent = e.message);
