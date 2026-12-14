# VDO.ai

VDO.ai is an AI-assisted video and audio intelligence workspace. The product direction is a searchable, timestamp-linked media evidence package: technical file structure, visual scenes, speech, audio events, on-screen text, provenance and AI explanations.

## Current deployed MVP

- React 19 + TypeScript + Vite 8 frontend, AppDeploy serverless backend.
- General AI chat and question-answering.
- Authenticated full-media uploads through a backend-proxied Gemini resumable upload flow.
- Video analysis through Gemini Interactions with resumable status polling.
- Audio analysis through the existing provider route.
- Account-bound media records for upload status, follow-up context and deletion.
- Public YouTube watch, Shorts, Live, embed and youtu.be references where supported by the provider.
- Limited browser fallback: up to five sampled video frames or a small audio preview. This is not continuous video understanding.
- Conversation export and installable PWA behavior.
- Evidence-aware prompts that distinguish visual observations, audible evidence, metadata and inference.
- Authenticated server-side perspective routing for full-media questions, using account-owned media references and a synchronized 18-profile catalog. It returns an advisory plan only; specialist analyzers are not yet executed.

## Current release limits

- Full-media upload cap: **1.5 GiB per file**. The limit has intentionally not been raised.
- Google Cloud Gemini video documentation currently restricts a Cloud Storage media input to just under 2 GiB per file. A source above 5 GB therefore requires object storage, segmentation and multiple analysis jobs.
- The hosted release does not yet run FFprobe/MediaInfo/ExifTool against original uploads or integrate the local FFprobe starter worker. It does not yet compute a cloud-verified evidence manifest, validate C2PA signatures, perform steganography analysis, carve arbitrary embedded payloads or inspect/decrypt DRM-protected tracks.
- Gemini video sampling is not a forensic frame-by-frame decode. Normal video sampling is approximately one frame per second and audio processing is low bitrate mono; rapid motion and subtle sound can be missed.
- Encrypted media cannot be made semantically readable without a valid authorized key or a lawful clear copy. VDO.ai will not bypass DRM or guess keys.
- No independent security audit, penetration test, load test or certification has been completed.

## Intended end-to-end design

1. Safe intake, file-signature detection, account ownership and quarantine.
2. SHA-256 integrity manifest and immutable original.
3. FFmpeg/FFprobe, MediaInfo and ExifTool container/stream inspection.
4. Scene boundaries, timestamped frame extraction and optional high-frame-rate review.
5. Speech-to-text, language detection, pseudonymous diarization and sound-event detection.
6. OCR for subtitles, captions, slides, signs and screen recordings.
7. C2PA provenance checks, encryption indicators and carefully qualified anomaly analysis.
8. Unified evidence graph and timeline linking all results to original offsets.
9. Scoped AI-agent tools, human approvals, audit logs and JSON/CSV/SRT/VTT/PDF exports.

See [docs/ANALYSIS_PIPELINE.md](docs/ANALYSIS_PIPELINE.md) and [docs/TECHNICAL_RESEARCH.md](docs/TECHNICAL_RESEARCH.md).

## Architecture in this repository

- Frontend: React 19, TypeScript and Vite 8.
- Backend: AppDeploy serverless HTTP router and authenticated handlers.
- Current AI provider: Gemini. The API key is stored only in encrypted AppDeploy backend secret `GEMINI_API_KEY`.
- Existing `media_usage` records persist quotas and account-bound media metadata. The browser sends ordered 3 MiB chunks to authenticated VDO.ai endpoints; the backend forwards them to Gemini. The browser never receives the API key or temporary Gemini upload URL.

## Local deterministic inventory starter

The repository now includes [workers/media_forensics](workers/media_forensics), a local FFprobe inventory CLI. It streams SHA-256 hashing and reports FFprobe-visible format, stream, subtitle, chapter, program and attachment metadata. It is not yet connected to the hosted application or a cloud job queue. Its unit tests use synthetic fixtures; a real-format integration corpus is still required.

Run it locally with:

```bash
python workers/media_forensics/analyze.py /path/to/video.mp4 --output report.json
python -m unittest discover -s workers/media_forensics -v
```

See [the worker README](workers/media_forensics/README.md) for Docker instructions and limitations.

## Local development

1. Install Node.js 20.19+ or 22.12+ and a compatible package manager.
2. Run `npm install`.
3. Run `npm run dev`.
4. Run `npm run build` before a release.

Never commit provider credentials, access tokens, user media, local environment files or build output.

See [SECURITY.md](SECURITY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) and [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md). Storage, media workers, egress and model inference can cost money; this project does not claim unlimited free processing.

## Multi-perspective agent design

See [the architecture](docs/PERSPECTIVE_AGENT_ARCHITECTURE.md) and [perspective registry](workers/perspective_engine/registry.json). The authenticated `/api/analysis/plan` endpoint applies the 18-profile selection rules to account-owned full-media records. It reports missing prerequisites and explicitly marks execution as `plan_only_not_executed`. Its server-side catalog is parity-tested against `workers/perspective_engine/registry.json`. It does not yet run FFprobe, specialist models, hardware probes, telemetry connectors or the separate Python worker.

## Human explanation and bounded security-review modes

VDO.ai includes user-selectable explanation profiles and defensive review scopes in [workers/perspective_engine/interaction_modes.json](workers/perspective_engine/interaction_modes.json), with the rationale documented in [docs/PERSPECTIVE_AGENT_ARCHITECTURE.md](docs/PERSPECTIVE_AGENT_ARCHITECTURE.md). These do not infer personal traits or execute security operations.
