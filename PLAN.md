# Strategy meetings: transcript to audio plan

Status: initial local implementation, 2026-12-15. Kokoro and Chatterbox preview and full render paths are implemented. Qwen, speaker mapping, summary mode, and public deployment controls remain planned.

## Goal and user flow

Turn a dated Markdown transcript in `transcripts/` into a listenable MP3 with a few deliberate choices, while retaining the video harness's local browser → API → worker → Hugging Face router shape. A user selects a transcript, sees an editable excerpt and an estimated duration and price, auditions a short sample, then generates the whole recording. The resulting audio appears beside the transcript with a player, download link, model, voice, settings, and actual usage metadata if the provider returns it.

One screen:

1. Transcript picker for the seven existing files, plus paste/upload Markdown. Show date, character count, estimated minutes, and a speaker count. Never alter the source file when cleaning text for speech.
2. Reading mode: **verbatim** (default), **light cleanup** (remove timestamps/filler only after preview), or **narrated summary** (a distinct, opt-in transformation). Show the exact text to be spoken before charging.
3. Model cards: **Economy / Kokoro**, **Expressive / Chatterbox Turbo**, and **Advanced / Qwen3-TTS CustomVoice** only when the selected hosted route supports the required voice/options. Display provider, language, voice samples, estimated price, and limitations. Hide unavailable routes instead of silently switching models.
4. Controls: voice, language/accent profile, pace, tone/emotion, pronunciation overrides, pause length, and speaker mapping. A capability manifest defines which are native model controls. Unsupported controls are labeled as text-preparation or audio post-processing; they must not be presented as guaranteed model features.
5. Preview: synthesize 15–30 seconds from a selected passage using the same model, voice, and chunking path. Show its estimated cost before submission. Generation is a separate explicit action.
6. Progress: queued, preparing, synthesizing chunk N of M, joining, complete/failed; play completed chunks while the rest runs, retry only failed chunks, and allow cancel.

## Model recommendation

Use the Hugging Face **text-to-speech** task and the hosted Inference Providers catalog. The linked `text-to-audio` list contains music and sound effect models and is not the right shortlist for spoken transcripts.

| Tier | Candidate | Why | Tradeoff / gate |
| --- | --- | --- | --- |
| Default | `hexgrad/Kokoro-82M` | Small, fast, Apache-2.0 model with named voices; best cost/quality starting point for a long English reading. Hugging Face uses it in the hosted TTS guide. | Less expressive control. Confirm provider, voice, language, and current price at runtime. |
| Expressive | `ResembleAI/chatterbox-turbo` | Stronger expressive narration and native paralinguistic tags, with lower compute than the full model. MIT model card. | English oriented; the model card's local example uses reference audio, so prove a usable hosted voice path before exposing it. Likely higher cost. |
| Advanced | `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice` | Multilingual and instruction driven tone/rate/emotion with preset timbres; Apache-2.0. | More complex controls and likely higher cost. Validate hosted provider support for instruction and voice parameters before enabling. |

Start with Kokoro and one verified expressive route. Treat Qwen as an experiment behind a capability flag until a 30-second preview passes a listening test. Avoid voice cloning in v1; if added later, require consent and an explicit reference-audio workflow.

## Price estimates and spending controls

Do not hardcode a universal price per model. Hugging Face routes to providers at their rates, and a model may have different prices or billing units across providers. Keep a dated server-side price catalog with `provider`, `model`, `unit` (input characters, output seconds, request, or compute time), `rate`, `currency`, `checkedAt`, and source URL. Refresh it from authoritative provider pricing when possible; otherwise update it manually with a visible date. Mark routes with stale or unknown pricing “estimate unavailable”; full generation remains available with that disclosure. The current implementation pins Kokoro and Chatterbox to DeepInfra and uses its published per-character prices checked 2026-12-15.

Estimate after text preparation and chunking: `characters × pricePerCharacter` or `estimatedAudioSeconds × pricePerSecond`, plus any per-request minimum and a configurable retry allowance. Estimate speech duration from word count and selected pace, not from characters alone. Show preview and full-job estimates; provider billing is authoritative. Persist the estimate and quoted rate in non-secret job metadata. Enforce a maximum input length and do not auto-retry a timed-out synthesis request that may already have been accepted.

Hugging Face's billing documentation says routed Inference Providers pass through provider prices without a Hugging Face markup. Account credits and enabled providers vary, so show “estimated provider charge before credits,” not an account balance prediction.

## Token and service architecture

```text
browser (React/Vite)
  └─ POST /api/audio/jobs with X-Harness-Hf-Token, transcript ID, model and controls
       API (FastAPI, local)
         ├─ choose pasted header or HF_TOKEN environment fallback
         ├─ validate transcript path against an allowlist and quote the job
         ├─ persist a token-free job manifest
         └─ HMAC-sign a short-lived job body containing hfToken → worker /jobs
              worker (Python)
                ├─ chunk text and call router.huggingface.co/v1/audio/speech
                ├─ save each returned audio chunk; join with ffmpeg
                └─ callback progress → API; API serves final MP3
```

Mirror the video harness's `vg-hf-token` session-only input, but use an app-specific storage key. The pasted token overrides `HF_TOKEN` for that request. Never place the token in a URL, transcript, job manifest, response, event, analytics payload, or browser log. Keep the API and worker on localhost in development; sign API-to-worker bodies with `EXPLAIN_WORKER_SECRET` and use an allowlisted callback. On a hosted deployment, use HTTPS, authenticated user sessions, restricted worker ingress, rate limits, and short job retention. A token is still present in browser session storage and in the API-to-worker body in transit; make that explicit in the UI.

The router's OpenAI-compatible speech endpoint accepts `model`, `voice`, and `input`, returning audio bytes. Use an adapter per hosted provider/model for optional style parameters and formats. Do not expose arbitrary provider JSON from the browser. A fine-grained token needs “Make calls to Inference Providers” permission. Use the HF router for inference, not direct unauthenticated model downloads.

## Long-form transcript handling

Parse Markdown into spoken text while preserving a map to source lines. Remove headings, timestamps and stage directions only according to the chosen reading mode. Segment at sentence/paragraph boundaries under the selected provider's measured request limit; retain speaker turns, pronunciation replacements, and consistent voice mapping. Generate one chunk at a time initially, with a small per-token concurrency cap and pacing as in the video worker. Normalize loudness and insert configurable inter-turn pauses when stitching. Cache by a hash of prepared text, model, provider, voice, and controls; never hash the token into a public cache key. Store per-chunk state so a failed job can resume without regenerating successful paid chunks.

The seven current transcripts are large enough that full-document, single-request TTS is unsuitable. The preview must use the exact preparation and synthesis path used by the full job. Separate cost for optional cleanup or summarization from speech generation.

## Build sequence and acceptance

1. Build transcript indexing and a read-only preview of prepared speech text. Unit test Markdown cleanup and speaker segmentation with representative excerpts from the existing files.
2. Implement the Kokoro hosted adapter and a 30-second preview, token gate, signed local worker handoff, scrubbed events, and MP3 playback.
3. Add durable chunk manifests, resume/cancel, cost quote and budget enforcement, full MP3 assembly, and download. Verify retries do not duplicate accepted paid requests.
4. Add a second hosted provider/model after a real end-to-end voice/parameter/price check. Introduce model capability cards and speaker voice mapping. Chatterbox Turbo passed the hosted preview check; speaker mapping remains planned.
5. Compare all seven transcripts on pronunciation, speaker consistency, pacing, latency, and actual provider bill; revise defaults before calling the workflow production ready.

Acceptance: an ordinary user can select any transcript, preview a passage, see the prepared text and cost range, generate a complete recording, and download/play it. Restarting the UI does not lose a running job. A token never appears in persisted job files or events. The chosen model and provider never change without a new quote.

## Research sources checked 2026-12-15

- HF hosted TTS guide: https://huggingface.co/docs/inference-providers/guides/text-to-speech
- HF provider pricing and billing: https://huggingface.co/docs/inference-providers/en/pricing
- Hosted TTS catalog: https://huggingface.co/models?pipeline_tag=text-to-speech&inference_provider=all&sort=trending
- Model cards: https://huggingface.co/hexgrad/Kokoro-82M ; https://huggingface.co/ResembleAI/chatterbox-turbo ; https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice
- Video harness reference: https://github.com/will-olson/video-gen-pipeline-v0/blob/f6b3d2e/docs/ARCHITECTURE.md
