# strategy-meetings-audio

Local transcript-to-speech studio for the Markdown files in `transcripts/`. It keeps the video harness pattern: browser → local API → signed worker → Hugging Face Inference Providers. See [PLAN.md](PLAN.md) for the larger product plan.

## Run

Requires Node 20+. From this directory:

```bash
cp .env.example .env
npm install
npm start
```

Open http://127.0.0.1:8787. The app binds only to `127.0.0.1`. The `ffmpeg-static` package supplies MP3 assembly; set `FFMPEG_PATH` to use a system binary instead. Run `npm test` for the local tests.

Paste a fine-grained Hugging Face token with “Make calls to Inference Providers” permission into the page, or put `HF_TOKEN` in `.env`. A pasted token wins for that job and is kept in browser `sessionStorage`, not saved with the job. Keep `.env` private. The token is passed in the signed API-to-worker request and then as a bearer token to the Hugging Face router. Generated chunks and job metadata live in ignored `data/jobs/`; the token and prepared text do not.

The app starts with dated DeepInfra prices for Kokoro and Chatterbox Turbo, pinned through the Hugging Face router. Quotes use the prepared character count and include a 10% allowance; they are estimates before credits, and the provider's bill is authoritative. Rates older than 30 days stop displaying as current estimates. You can update each rate, source URL, and checked date through the corresponding environment variables shown in `.env.example`. Full generation remains available without a current estimate.

Kokoro 82M and Chatterbox Turbo are selectable hosted models; both passed a short live hosted preview on 2026-12-15. Qwen3 CustomVoice is visible as a candidate, but disabled until its hosted controls and billing are validated. Pace is an ffmpeg post-process control; tone and accent are limited to the selected voice. There is no voice cloning or automatic summarization.

The app prepares text without modifying the Markdown source, splits long text into provider-sized chunks, and saves completed chunks for reuse if a job needs to be submitted again. A server restart marks an active job interrupted; submit it again with the token to reuse its cached chunks. A user may cancel a running job. A timed-out provider call is not retried automatically because it may have been accepted and billed.

Choosing a meeting clears any pasted-text override. The page explicitly says whether the full MP3 will use pasted text or the complete selected transcript, and quotes their different character counts. Previews use about 60 words from the prepared text (roughly 30 seconds); full generation uses every prepared chunk.

The audio library sits above the three studio columns. Completed full MP3s appear as scrollable meeting presets with previous/next buttons and arrow-key selection. The stereo deck shows the selected recording, measured duration, rewind 15 seconds, forward 30 seconds, a seekable timeline, a speed button (1×, 1.25×, 1.5×, 2×, 0.75×), volume, and download. The server supports MP3 byte ranges so seeking works within long recordings. Preview clips stay in the job area. Switching between meeting tabs does not stop the library player or a running render. Each job has its own progress and cancel control; multiple jobs can run at once. Completed MP3s stay under ignored `data/jobs/` until removed manually.

This is a local single-user application. Before hosting it publicly, add user authentication, HTTPS, worker ingress restrictions, rate limits, storage retention, and a pricing integration. The local API and worker currently run as two listeners in one Node process.
