import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = ms => new Promise(r => setTimeout(r, ms));
async function freePort() {
  const server = http.createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise(r => server.close(r));
  return port;
}
test('local API signs a job, synthesizes, and delivers MP3', { timeout: 15000 }, async () => {
  const apiPort = await freePort(), workerPort = await freePort();
  const mock = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer hf_mock');
    const body = JSON.parse(await new Promise(r => { let s=''; req.on('data', c => s+=c); req.on('end', () => r(s)); }));
    assert.equal(body.model, 'hexgrad/Kokoro-82M:deepinfra');
    await wait(30);
    res.writeHead(200, { 'content-type': 'audio/mpeg' });
    res.end(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000)]));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-audio-test-'));
  const fakeFfmpeg = path.join(temp, 'ffmpeg');
  fs.writeFileSync(fakeFfmpeg, '#!/usr/bin/env node\nconst fs=require("fs");const a=process.argv.slice(2);fs.copyFileSync(a[a.indexOf("-i")+1],a.at(-1));\n');
  fs.chmodSync(fakeFfmpeg, 0o755);
  const env = {
    ...process.env, PORT: String(apiPort), WORKER_PORT: String(workerPort),
    SPEECH_ROUTER_URL: `http://127.0.0.1:${mock.address().port}/speech`,
    KOKORO_USD_PER_MILLION_CHARS: '1',
    KOKORO_PRICE_SOURCE: 'https://example.com/price',
    KOKORO_PRICE_CHECKED_AT: new Date().toISOString().slice(0,10),
    EXPLAIN_WORKER_SECRET: 'test-secret',
    FFMPEG_PATH: fakeFfmpeg,
    DATA_DIR: path.join(temp, 'jobs'),
    PATH: temp + path.delimiter + process.env.PATH
  };
  const app = spawn(process.execPath, ['src/server.js'], { cwd: root, env, stdio: 'ignore' });
  try {
    let ready = false;
    for (let i=0;i<50;i++) { try { await fetch(`http://127.0.0.1:${apiPort}/api/bootstrap`); ready=true; break; } catch { await wait(50); } }
    assert.ok(ready, 'server starts');
    const submitted = await fetch(`http://127.0.0.1:${apiPort}/api/jobs`, { method:'POST', headers:{'content-type':'application/json','x-harness-hf-token':'hf_mock'}, body:JSON.stringify({ text:'This is a short test passage.', preview:true, model:'kokoro', voice:'af_heart', pace:1, pauseMs:0 }) });
    const job = await submitted.json();
    assert.equal(submitted.status, 202, JSON.stringify(job));
    let status;
    for (let i=0;i<80;i++) {
      status = await (await fetch(`http://127.0.0.1:${apiPort}/api/jobs/${job.id}`)).json();
      if (['complete','failed'].includes(status.status)) break;
      await wait(50);
    }
    assert.equal(status.status, 'complete', status.error);
    const audio = await fetch(`http://127.0.0.1:${apiPort}/api/jobs/${job.id}/audio`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(audio.headers.get('accept-ranges'), 'bytes');
    const audioUrl = `http://127.0.0.1:${apiPort}/api/jobs/${job.id}/audio`;
    const first = await fetch(audioUrl, { headers: { Range: 'bytes=0-2' } });
    assert.equal(first.status, 206);
    assert.equal(first.headers.get('content-range'), 'bytes 0-2/2003');
    assert.equal(first.headers.get('content-length'), '3');
    assert.equal(Buffer.from(await first.arrayBuffer()).toString(), 'ID3');
    const middle = await fetch(audioUrl, { headers: { Range: 'bytes=1000-1009' } });
    assert.equal(middle.status, 206);
    assert.equal((await middle.arrayBuffer()).byteLength, 10);
    const end = await fetch(audioUrl, { headers: { Range: 'bytes=-3' } });
    assert.equal(end.status, 206);
    assert.equal(end.headers.get('content-range'), 'bytes 2000-2002/2003');
    const invalid = await fetch(audioUrl, { headers: { Range: 'bytes=2003-' } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), 'bytes */2003');
    const saved = fs.readFileSync(path.join(temp, 'jobs', job.id, 'job.json'), 'utf8');
    assert.ok(!saved.includes('hf_mock'));
    assert.ok(!saved.includes('This is a short test passage'));
    const longText = ('A sentence for a complete meeting recording. ').repeat(110);
    const previewQuote = await (await fetch(`http://127.0.0.1:${apiPort}/api/prepare`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ text:longText, model:'kokoro', preview:true }) })).json();
    const fullQuote = await (await fetch(`http://127.0.0.1:${apiPort}/api/prepare`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ text:longText, model:'kokoro' }) })).json();
    assert.equal(previewQuote.quote.words, 60);
    assert.equal(fullQuote.quote.words, 770);
    assert.ok(fullQuote.chunkCount > previewQuote.chunkCount);
    const [full, second] = await Promise.all([
      fetch(`http://127.0.0.1:${apiPort}/api/jobs`, { method:'POST', headers:{'content-type':'application/json','x-harness-hf-token':'hf_mock'}, body:JSON.stringify({ text:longText, model:'kokoro', voice:'af_heart' }) }),
      fetch(`http://127.0.0.1:${apiPort}/api/jobs`, { method:'POST', headers:{'content-type':'application/json','x-harness-hf-token':'hf_mock'}, body:JSON.stringify({ text:longText + ' Another meeting ends.', model:'kokoro', voice:'af_heart' }) })
    ]);
    assert.equal(full.status, 202);
    assert.equal(second.status, 202);
    const fullJob = await full.json();
    const secondJob = await second.json();
    assert.ok(fullJob.total > 1);
    let finished;
    for (let i=0;i<80;i++) {
      finished = await (await fetch(`http://127.0.0.1:${apiPort}/api/jobs/${fullJob.id}`)).json();
      if (['complete','failed'].includes(finished.status)) break;
      await wait(50);
    }
    assert.equal(finished.status, 'complete', finished.error);
    assert.equal(finished.completed, fullJob.total);
    let secondFinished;
    for (let i=0;i<80;i++) {
      secondFinished = await (await fetch(`http://127.0.0.1:${apiPort}/api/jobs/${secondJob.id}`)).json();
      if (['complete','failed'].includes(secondFinished.status)) break;
      await wait(50);
    }
    assert.equal(secondFinished.status, 'complete', secondFinished.error);
    const library = await (await fetch(`http://127.0.0.1:${apiPort}/api/library`)).json();
    assert.deepEqual(new Set(library.recordings.map(r => r.id)), new Set([fullJob.id, secondJob.id]));
  } finally {
    app.kill(); mock.close();
    fs.rmSync(temp, { recursive:true, force:true });
  }
});
