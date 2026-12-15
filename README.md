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
- The currently hosted AppDeploy snapshot still does not run FFprobe. The repository now contains an asynchronous FFprobe worker and AppDeploy job/report integration, but these changes are not live until the separate worker is hosted, the three worker secrets are configured and the AppDeploy app is redeployed. C2PA signature validation, steganography analysis, arbitrary payload carving and DRM decryption are not implemented.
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

## Repository implementation: asynchronous FFprobe integration

The repository now includes a separate service in [workers/media_forensics_service](workers/media_forensics_service). It exposes an authenticated asynchronous job API, persists its queue in SQLite, fetches original chunks from the authenticated AppDeploy source gateway, verifies each chunk and the full-file SHA-256, then runs the existing FFprobe inventory CLI against a disk-backed file. It sends a validated JSON report to an authenticated AppDeploy callback.

The AppDeploy backend source adds conditional original-byte staging during new upload sessions, job start/status routes, owner-scoped internal source/report callbacks, private JSON report storage and planner evidence updates. The frontend source includes a job panel with progress and a report link.

**This is repository code, not yet a live end-to-end deployment.** Before this feature works in the hosted app, deploy the container service with persistent storage and configure these AppDeploy backend secrets:

- `MEDIA_WORKER_URL`: the worker's HTTPS base URL.
- `MEDIA_WORKER_SHARED_SECRET`: a high-entropy secret of at least 32 characters, identical in the worker environment and AppDeploy secret store.
- `MEDIA_WORKER_CALLBACK_BASE_URL`: the HTTPS AppDeploy API base path, for example `https://api-v2.appdeploy.ai/app/vidscope-ai-al7ecb`.

Only upload sessions created while all three secrets are configured stage the original bytes and register them in the retention queue. Files uploaded earlier must be uploaded again after setup. Staged chunks use 3 MiB parts. The repository now defines an hourly AppDeploy cron that processes at most 50 queue records per invocation: it removes originals after successful/terminal scans, expires unscanned originals after 7 days from the last accepted upload chunk (or scan start), and retries failed storage cleanup on later page sweeps. An expired active job is made unavailable to the source gateway and cancelled best-effort before its staged chunks are removed. The worker also retains callback-failed local reports for up to 7 days and terminal local job rows for 30 days. Private JSON reports remain available until the owner deletes the media; they are not automatically expired by this source-retention sweep. User-requested media deletion removes the report and any remaining staged chunks. The feature branch also separates detach/new-chat/sign-out from deletion and adds a non-destructive Cancel scan action; cancelling a scan stops worker processing but retains the user's provider media copy. This policy applies to VDO.ai's staged source copy, not the original on the user's device or the separate Gemini provider copy. See [the retention policy](docs/DATA_RETENTION.md). See [worker image release and digest-pinning policy](docs/WORKER_IMAGE_RELEASE.md). The cron only becomes active after the AppDeploy app is redeployed with cron.json; the older hosted snapshot does not contain it.

The worker supports the existing **1.5 GiB** file limit; it is not a TB-scale or distributed worker fleet. Run one worker process per container with a persistent volume. The container includes a volume-ownership entrypoint that drops back to non-root UID 10001 before Uvicorn/FFprobe. See the [Oracle Cloud Always Free ARM64 worker deployment guide](infra/oracle-cloud/README.md), the [Railway deployment and live acceptance guide](docs/RAILWAY_WORKER_DEPLOYMENT.md), and the optional [Kubernetes worker baseline](infra/kubernetes/README.md). The K8s baseline intentionally uses one replica while the job queue is SQLite-backed. The event log is application-maintained and not a certified chain of custody. SHA-256 proves byte consistency, not that the recording is authentic. See the [worker deployment and security guide](workers/media_forensics_service/README.md).

## Local deterministic inventory starter

The repository now includes [workers/media_forensics](workers/media_forensics), a local FFprobe inventory CLI. It streams SHA-256 hashing and reports FFprobe-visible format, stream, subtitle, chapter, program and attachment metadata. It is not yet connected to the hosted application or a cloud job queue. Its unit tests use synthetic fixtures; a real-format integration corpus is still required.

Run it locally with:

```bash
python workers/media_forensics/analyze.py /path/to/video.mp4 --output report.json
python -m unittest discover -s workers/media_forensics -v
```

See [the worker README](workers/media_forensics/README.md) for Docker instructions and limitations. See [the Railway deployment guide](docs/RAILWAY_WORKER_DEPLOYMENT.md) for the separate asynchronous FFprobe service.

## Local development

1. Install Node.js 22.16.0 (or a compatible Node.js 22.12+ runtime).
2. Run `npm ci` to install the exact reviewed dependency tree from `package-lock.json`.
3. Run `npm run dev`.
4. Run `npm run build` before a release.

Dependency updates must be intentional: change the dependency in `package.json`, regenerate `package-lock.json` with npm, review both diffs, run the dependency audit and build, then commit both files together. CI does not create or refresh lockfiles.

Never commit provider credentials, access tokens, user media, local environment files or build output.

See [SECURITY.md](SECURITY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), [docs/DATA_RETENTION.md](docs/DATA_RETENTION.md), [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md), the [worker backup and recovery runbook](docs/WORKER_BACKUP_RECOVERY.md) and the [full-stack platform engineering blueprint](docs/PLATFORM_ENGINEERING_BLUEPRINT.md). Storage, media workers, egress and model inference can cost money; this project does not claim unlimited free processing.

## Multi-perspective agent design

See [the architecture](docs/PERSPECTIVE_AGENT_ARCHITECTURE.md) and [perspective registry](workers/perspective_engine/registry.json). The authenticated `/api/analysis/plan` endpoint applies the 18-profile selection rules to account-owned full-media records. It reports missing prerequisites and explicitly marks execution as `plan_only_not_executed`. Its server-side catalog is parity-tested against `workers/perspective_engine/registry.json`. It does not yet run FFprobe, specialist models, hardware probes, telemetry connectors or the separate Python worker.

## Human explanation and bounded security-review modes

VDO.ai includes user-selectable explanation profiles and defensive review scopes in [workers/perspective_engine/interaction_modes.json](workers/perspective_engine/interaction_modes.json), with the rationale documented in [docs/PERSPECTIVE_AGENT_ARCHITECTURE.md](docs/PERSPECTIVE_AGENT_ARCHITECTURE.md). These do not infer personal traits or execute security operations.
