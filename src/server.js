import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { MODELS, transcriptNames, transcript, prepare, chunks, quote } from './core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const transcripts = path.join(root, 'transcripts');
const data = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data', 'jobs');
const publicDir = path.join(root, 'public');
fs.mkdirSync(data, { recursive: true });
for (const line of (fs.existsSync(path.join(root, '.env')) ? fs.readFileSync(path.join(root, '.env'), 'utf8') : '').split('\n')) {
  const match = line.match(/^([A-Z_]+)=(.*)$/);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
}
const secret = process.env.EXPLAIN_WORKER_SECRET || crypto.randomBytes(32).toString('hex');
const host = '127.0.0.1';
const apiPort = Number(process.env.PORT || 8787);
const workerPort = Number(process.env.WORKER_PORT || 8080);
const pending = new Map();
const active = new Map();
function currentPrice(model) {
  const fallback = MODELS[model]?.price;
  if (!fallback) return null;
  const prefix = model.toUpperCase();
  const configured = { usdPerMillionChars: process.env[`${prefix}_USD_PER_MILLION_CHARS`], source: process.env[`${prefix}_PRICE_SOURCE`], checkedAt: process.env[`${prefix}_PRICE_CHECKED_AT`] };
  const selected = configured.usdPerMillionChars && configured.source && configured.checkedAt ? configured : fallback;
  const checked = Date.parse(selected.checkedAt + 'T00:00:00Z');
  return Number(selected.usdPerMillionChars) > 0 && /^https:\/\//.test(selected.source) && Number.isFinite(checked) && checked <= Date.now() && Date.now() - checked < 31 * 86400000 ? selected : null;
}
for (const id of fs.readdirSync(data)) {
  if (!/^[a-f0-9]{32}$/.test(id)) continue;
  try {
    const job = load(id);
    if (['queued', 'synthesizing', 'joining', 'cancelling'].includes(job.status)) update(id, { status: 'failed', error: 'The server restarted. Submit again to continue using saved chunks.' });
  } catch { /* Ignore unrelated files. */ }
}

function send(res, code, value, headers = {}) {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  res.writeHead(code, { 'Content-Type': typeof value === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
async function body(req, max = 3_000_000) {
  let total = 0, parts = [];
  for await (const part of req) { total += part.length; if (total > max) throw new Error('Request too large'); parts.push(part); }
  return Buffer.concat(parts);
}
function manifest(id) { return path.join(data, id, 'job.json'); }
function load(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid job ID');
  return JSON.parse(fs.readFileSync(manifest(id), 'utf8'));
}
function save(job) {
  fs.mkdirSync(path.dirname(manifest(job.id)), { recursive: true });
  fs.writeFileSync(manifest(job.id), JSON.stringify(job, null, 2));
}
function update(id, fields) { const job = { ...load(id), ...fields, updatedAt: new Date().toISOString() }; save(job); return job; }
function signed(raw) { return crypto.createHmac('sha256', secret).update(raw).digest('hex'); }
function publicJob(job) { const { text, ...safe } = job; return safe; }
function durationSeconds(file) {
  const result = spawnSync(process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg', ['-hide_banner', '-i', file], { encoding: 'utf8', maxBuffer: 100000 });
  const match = result.stderr?.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  return match ? Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 10) / 10 : null;
}
function library() {
  return fs.readdirSync(data).flatMap(id => {
    if (!/^[a-f0-9]{32}$/.test(id)) return [];
    try {
      const job = load(id), audio = path.join(data, id, 'audio.mp3');
      if (job.status !== 'complete' || job.preview || !fs.existsSync(audio)) return [];
      if (transcriptNames(transcripts).includes(job.transcript) && job.estimate?.characters < transcript(transcripts, job.transcript).length / 2) return [];
      const size = fs.statSync(audio).size;
      if (size < 1024) return [];
      return [{ id, transcript: job.transcript, model: MODELS[job.options.model]?.label || job.options.model, voice: job.options.voice, createdAt: job.createdAt, durationSeconds: durationSeconds(audio), bytes: size, url: `/api/jobs/${id}/audio` }];
    } catch { return []; }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function selectedText(input) {
  const raw = input.text != null ? String(input.text) : transcript(transcripts, input.transcript);
  if (raw.length > 150000) throw new Error('Transcript exceeds 150,000 characters');
  const text = prepare(raw, input.mode || 'verbatim', input.pronunciation || '');
  if (!text) throw new Error('Transcript is empty');
  return input.preview ? text.split(/\s+/).slice(0, 60).join(' ') : text;
}
function settings(input) {
  if (MODELS[input.model]?.status !== 'enabled') throw new Error('That hosted model is not enabled');
  if (!MODELS[input.model].voices.includes(input.voice)) throw new Error('Unsupported voice');
  const pace = Number(input.pace ?? 1);
  const pauseMs = Number(input.pauseMs ?? 250);
  if (!Number.isFinite(pace) || pace < .8 || pace > 1.2 || !Number.isFinite(pauseMs) || pauseMs < 0 || pauseMs > 1500) throw new Error('Invalid pace or pause');
  return { model: input.model, voice: input.voice, pace, pauseMs };
}
async function api(req, res) {
  const url = new URL(req.url, `http://${host}:${apiPort}`);
  try {
    if (req.method === 'GET' && url.pathname === '/api/library') return send(res, 200, { recordings: library() });
    if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
      return send(res, 200, { transcripts: transcriptNames(transcripts).map(name => ({ name, characters: transcript(transcripts, name).length })), models: MODELS, tokenConfigured: Boolean(process.env.HF_TOKEN) });
    }
    if (req.method === 'POST' && url.pathname === '/api/prepare') {
      const input = JSON.parse((await body(req)).toString());
      const text = selectedText(input);
      return send(res, 200, { text, quote: quote(text, currentPrice(input.model || 'kokoro')), chunkCount: chunks(text).length });
    }
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      const input = JSON.parse((await body(req)).toString());
      const options = settings(input), text = selectedText(input);
      const estimate = quote(text, currentPrice(options.model));
      const token = String(req.headers['x-harness-hf-token'] || process.env.HF_TOKEN || '').trim();
      if (!token) throw new Error('Add a Hugging Face token for Inference Providers');
      const id = crypto.randomBytes(16).toString('hex');
      const job = { id, transcript: input.text?.trim() ? 'pasted text' : input.transcript, preview: Boolean(input.preview), options, estimate, status: 'queued', completed: 0, total: chunks(text).length, createdAt: new Date().toISOString() };
      save(job);
      const payload = JSON.stringify({ id, text, token, options, preview: job.preview });
      const result = await fetch(`http://${host}:${workerPort}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-explain-signature': signed(payload) }, body: payload, signal: AbortSignal.timeout(10000) });
      if (!result.ok) { update(id, { status: 'failed', error: 'Worker rejected the job' }); throw new Error('Worker rejected the job'); }
      return send(res, 202, publicJob(job));
    }
    const jobMatch = url.pathname.match(/^\/api\/jobs\/([a-f0-9]{32})(?:\/(audio|cancel))?$/);
    if (jobMatch) {
      const [, id, action] = jobMatch;
      if (req.method === 'GET' && !action) return send(res, 200, publicJob(load(id)));
      if (req.method === 'POST' && action === 'cancel') {
        update(id, { status: 'cancelling' });
        active.get(id)?.abort();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && action === 'audio') {
        const file = path.join(data, id, 'audio.mp3');
        if (!fs.existsSync(file) || load(id).status !== 'complete') return send(res, 404, { error: 'Audio not ready' });
        const size = fs.statSync(file).size;
        const headers = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Disposition': `inline; filename="${id}.mp3"` };
        const range = req.headers.range;
        if (range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(range);
          let start, end;
          if (match && (match[1] || match[2])) {
            if (match[1]) { start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1; }
            else { const suffix = Number(match[2]); start = Math.max(0, size - suffix); end = size - 1; }
          }
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start || !match?.[1] && start === size) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
            return res.end();
          }
          end = Math.min(end, size - 1);
          res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
          return fs.createReadStream(file, { start, end }).pipe(res);
        }
        res.writeHead(200, { ...headers, 'Content-Length': size });
        return fs.createReadStream(file).pipe(res);
      }
    }
    if (req.method === 'GET') {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!['index.html', 'app.js', 'style.css'].includes(file)) return send(res, 404, { error: 'Not found' });
      const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
      res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
      return fs.createReadStream(path.join(publicDir, file)).pipe(res);
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) { return send(res, error.code === 'ENOENT' ? 404 : 400, { error: error.message }); }
}

async function synthesize(text, token, model, voice, signal) {
  const speechUrl = process.env.SPEECH_ROUTER_URL || 'https://router.huggingface.co/v1/audio/speech';
  if (process.env.SPEECH_ROUTER_URL && !/^http:\/\/127\.0\.0\.1:\d+\//.test(speechUrl)) throw new Error('Test speech router must be local');
  const response = await fetch(speechUrl, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODELS[model].id, voice: voice === 'default' ? '' : voice, input: text, response_format: 'mp3' }), signal: AbortSignal.any([signal, AbortSignal.timeout(180000)])
  });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Hugging Face rejected the token' : `Speech provider returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 100 || !((bytes[0] === 0x49 && bytes.subarray(0, 3).toString() === 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) throw new Error('Provider did not return MP3 audio');
  return bytes;
}
async function ffmpegConcat(files, output, pace, pauseMs) {
  const args = ['-y'];
  for (const file of files) args.push('-i', file);
  const filters = files.map((_, i) => `[${i}:a]atempo=${pace},apad=pad_dur=${pauseMs / 1000}[a${i}]`).join(';');
  args.push('-filter_complex', filters + ';' + files.map((_, i) => `[a${i}]`).join('') + `concat=n=${files.length}:v=0:a=1[out]`, '-map', '[out]', '-codec:a', 'libmp3lame', '-q:a', '3', output);
  await new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg', args, { stdio: 'ignore' });
    child.on('error', () => reject(new Error('ffmpeg is required for assembly')));
    child.on('exit', code => code === 0 ? resolve() : reject(new Error('ffmpeg assembly failed')));
  });
}
async function run(job) {
  const controller = new AbortController();
  active.set(job.id, controller);
  const list = chunks(job.text), dir = path.join(data, job.id), files = [];
  const cache = path.join(data, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  try {
    update(job.id, { status: 'synthesizing' });
    for (let i = 0; i < list.length; i++) {
      if (controller.signal.aborted) throw new Error('Cancelled');
      const file = path.join(dir, `chunk-${String(i).padStart(3, '0')}.mp3`);
      const cacheKey = crypto.createHash('sha256').update(JSON.stringify([list[i], job.options.model, job.options.voice])).digest('hex');
      const cached = path.join(cache, cacheKey + '.mp3');
      if (!fs.existsSync(file) && fs.existsSync(cached)) fs.copyFileSync(cached, file);
      if (!fs.existsSync(file)) {
        const bytes = await synthesize(list[i], job.token, job.options.model, job.options.voice, controller.signal);
        fs.writeFileSync(file, bytes);
        fs.copyFileSync(file, cached);
      }
      files.push(file);
      update(job.id, { completed: i + 1 });
    }
    update(job.id, { status: 'joining' });
    await ffmpegConcat(files, path.join(dir, 'audio.mp3'), job.options.pace, job.options.pauseMs);
    update(job.id, { status: 'complete' });
  } catch (error) {
    update(job.id, { status: controller.signal.aborted ? 'cancelled' : 'failed', error: error.name === 'AbortError' ? 'Cancelled' : error.message });
  } finally { active.delete(job.id); pending.delete(job.id); }
}
async function worker(req, res) {
  try {
    if (req.method !== 'POST' || req.url !== '/jobs') return send(res, 404, { error: 'Not found' });
    const raw = await body(req, 200000);
    const signature = String(req.headers['x-explain-signature'] || '');
    if (!/^[a-f0-9]{64}$/.test(signature) || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(signed(raw)))) return send(res, 401, { error: 'Bad signature' });
    const job = JSON.parse(raw.toString());
    if (MODELS[job.options?.model]?.status !== 'enabled' || !/^[a-f0-9]{32}$/.test(job.id)) throw new Error('Invalid job');
    if (pending.has(job.id) || load(job.id).status !== 'queued') throw new Error('Job already accepted');
    pending.set(job.id, job);
    send(res, 202, { accepted: job.id });
    setImmediate(() => run(job));
  } catch (error) { send(res, 400, { error: error.message }); }
}
http.createServer(worker).listen(workerPort, host);
http.createServer(api).listen(apiPort, host, () => console.log(`Strategy meetings audio: http://${host}:${apiPort}`));
