# VDO.ai Production Readiness Plan

## Current state

The currently hosted AppDeploy snapshot provides a React/Vite chat UI, authenticated account-bound uploads, backend-proxied Gemini resumable chunks, Gemini video/audio interactions and limited sampled-frame/audio preview. The repository now includes an asynchronous FFprobe service, AppDeploy-side job/report integration, automatic source-retention queue and cron, a Railway runbook, an optional single-replica Kubernetes worker baseline, PR DevSecOps gates and a tag-triggered worker image release pipeline. These source changes have not been deployed, no worker image has been released, and no Railway worker or Kubernetes cluster has been provisioned. The container runs Uvicorn and FFprobe as UID 10001. It is a single-service queue, not a horizontally scaled worker fleet. The [platform engineering blueprint](PLATFORM_ENGINEERING_BLUEPRINT.md) defines the staged UI, API, data, cloud, CI/CD, DevSecOps, network and operations plan.

The worker container also includes a standard-library backup/verify/restore CLI for consistent SQLite queue snapshots and callback-recovery reports. Automated tests cover safe restore and archive validation. This is an operator-run procedure only: no recurring cloud backup job, encrypted off-site destination or scheduled restore drill has been configured. See [the worker backup and recovery runbook](WORKER_BACKUP_RECOVERY.md).

## Release gates

### Intake and integrity
- Sniff real file signatures and flag MIME/extension mismatch.
- The repository implementation hashes each 3 MiB upload part and verifies each part and the assembled source in the separate worker. A production deployment still needs the worker secrets, persistent storage and operational checks.
- Preserve immutable originals; store all transformations as derived artifacts.
- Quarantine suspicious files and enforce per-file/account/tenant/global quotas.
- Implement user-controlled retention and verifiable deletion.
- Repository source now includes an hourly AppDeploy cron, a dedicated retention queue and bounded cleanup retries. It expires unscanned staged originals 7 days after the last accepted upload chunk (or scan start), removes source chunks after terminal jobs and blocks expired active jobs or stale upload sessions before storage deletion. It also retains worker-local callback reports for 7 days and terminal queue rows for 30 days. This is not live until the AppDeploy snapshot is redeployed with cron.json; no live worker/storage integration test has been run. User deletion remains the only path that deletes the private report.

### Container and stream parsing
- Run pinned FFmpeg/FFprobe and MediaInfo builds in a sandbox.
- Cover MP4/MOV/ISO BMFF, Matroska/WebM, AVI/RIFF, MPEG-PS/TS, 3GP, FLV, ASF/WMV, Ogg, WAV/RF64 and selected MXF variants.
- Inventory all video/audio/subtitle/data/attachment streams.
- Extract chapters, tags, time bases, codec profiles, extradata, frame rates, packet timestamps and parser warnings.
- Include malformed/truncated, fragmented, variable-frame-rate, interlaced and multi-track test inputs.

### >5 GB processing
- Configure dedicated object storage and direct resumable/multipart upload with short-lived scoped access.
- Host the repository's FastAPI/FFprobe worker service with persistent storage, secure secrets, health monitoring and bounded resources; do not decode/transcode multigigabyte files in a short serverless handler. The Railway runbook specifies a 5 GB mounted volume, 2 GB RAM, 2 vCPU and a non-root runtime after volume initialization.
- Segment by timestamps or safe stream-copy boundaries; preserve source offsets and record each transformation.
- Keep every AI-provider segment below the provider per-input cap. Gemini Cloud Storage video inputs are currently capped below 2 GiB per file.
- Analyse segments independently, persist checkpoints and partial results, retry only failed work, then merge with stable global timestamps and overlap de-duplication.
- Add automatic retry policies for callback failures, retention cleanup scheduling, quotas, billing alerts, cross-account negative tests and load tests.

### Audio, visuals and text
- Add ASR with timestamps, language detection and confidence.
- Add diarization with generic speaker labels, not personal identity.
- Add sound-event detection and time alignment.
- Add scene detection, timestamped frames and optional optical-flow/high-frame-rate analysis.
- Add OCR with bounding boxes and timestamped crops.
- Preserve subtitle tracks and compare them with generated transcripts.

### Provenance and forensic indicators
- Parse and validate C2PA manifest, signatures, trust, content binding and ingredients.
- Inspect supported encryption/protection markers; do not bypass DRM or recover keys.
- Detect unexpected attachments, appended bytes, duplicate tracks and parser anomalies in a controlled sandbox.
- Treat steganography and deepfake detection as probabilistic indicators with calibrated confidence and human review.

### Agent, reports and operations
- Add evidence graph, searchable transcript, timeline and linked evidence cards.
- Restrict agent tools to a registry; require approval for destructive actions and external sharing.
- Export JSON, CSV, SRT, VTT and human-readable PDF.
- Add data export/deletion, consent, retention, audit trail and incident runbooks.
- Complete unit/integration/fuzz tests, cross-account negative tests, security/load/chaos tests, accessibility review, SBOM and independent penetration testing.

## Cost and reliability

Large storage, CPU/GPU worker time, egress and AI inference are not inherently free. Introduce per-tenant budgets, maximum runtimes, user-visible estimates and hard spend controls before public launch. No SLO or certification should be claimed before evidence supports it.


## Platform-wide delivery contract

Use [the full-stack platform engineering blueprint](PLATFORM_ENGINEERING_BLUEPRINT.md) as the implementation roadmap and release gate. It separates current AppDeploy ownership from the optional worker runtime, defines non-destructive media UX acceptance tests, the future database model, DevSecOps/CI/CD controls, network boundaries, Kubernetes adoption gates and staged release sequencing.
