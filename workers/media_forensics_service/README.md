# VDO.ai asynchronous media-forensics service

This FastAPI service runs the repository's existing FFprobe inventory analyzer behind a private, authenticated asynchronous job API. It is designed as a separate container service, not as a long-running task inside an AppDeploy serverless request.

## What it does

- Accepts a job envelope from the authenticated VDO.ai backend.
- Persists job state in SQLite (WAL mode) on a mounted persistent volume.
- Downloads original-media chunks one at a time through VDO.ai's authenticated source gateway.
- Requests a fresh short-lived signed object URL for each chunk; signed URLs are not stored in the durable job queue.
- Verifies every downloaded chunk against the SHA-256 manifest created during the authenticated upload.
- Reassembles the file on disk, verifies the overall SHA-256, then runs the existing FFprobe analyzer.
- Verifies the source hash remained stable during FFprobe inspection.
- Returns the complete report to the authenticated VDO.ai result callback and deletes the temporary local media file.
- The runtime container contains a statically linked **FFprobe 9.1-only** binary built from the official FFmpeg source release. The Docker build verifies the upstream PGP signature against FFmpeg's pinned release-key fingerprint before compilation. It includes demuxers and parsers for local file inventory, but disables FFmpeg/FFplay, decoders, encoders, filters, muxers, hardware devices and network protocols. The worker downloads media through the authenticated AppDeploy gateway; FFprobe receives only the local staged file path.
- Supports status checks and cancellation requests. During active inspection the worker polls the cancellation state while FFprobe runs, terminates the child process on request, removes temporary media and does not publish a stale report. Callback-failed reports can also be cancelled and removed from the worker volume.

## API

All /v1 routes require Authorization: Bearer VDOAI_WORKER_SHARED_SECRET. The queue loop retries transient polling failures with bounded exponential backoff; an unexpected job crash is reported with a sanitized `worker_internal_error` code so the background thread can continue serving later jobs.

- GET /healthz — liveness.
- GET /readyz — readiness; checks authentication configuration, FFprobe availability, a live worker thread, SQLite readability and writable data/work/report directories.
- GET /v1/metrics — authenticated aggregate queue counts, byte totals, oldest queued age, configured admission limits, volume usage and process uptime; no job or asset identifiers are exposed.
- POST /v1/jobs — enqueue an idempotent job; returns HTTP 202, or HTTP 429 with `Retry-After: 30` when bounded queue capacity is exhausted. Existing idempotent job submissions remain safe when the queue is full.
- GET /v1/jobs/{job_id} — read status and progress, including `cancel_requested` while an active job is stopping.
- POST /v1/jobs/{job_id}/retry-callback — retry delivery of a saved success report or sanitized failure result without rerunning FFprobe.
- DELETE /v1/jobs/{job_id} — cancel queued work or request cancellation of running work.

The backend-to-worker job request includes a list of expected chunk SHA-256 values, file length, MIME type, original file name, and two HTTPS callback URLs. For the worker queue and callback-recovery report backup procedure, see [the worker backup and recovery runbook](../../docs/WORKER_BACKUP_RECOVERY.md). The worker authenticates its callbacks using the same shared secret. Callback and source-gateway hostnames are allowlisted. If report delivery fails after inspection, the worker retains the completed report on its persistent volume and the retry-callback endpoint redelivers it. Failed inspections retain their sanitized failure code for callback retry. Keep the worker's /data volume persistent; an ephemeral filesystem breaks this recovery path.

## Run locally with Docker

From the repository root, create a random secret with at least 32 characters and set it in your shell. Do not commit the value.

PowerShell:

```powershell
$env:VDOAI_WORKER_SHARED_SECRET = "<set-a-random-secret-of-at-least-32-characters>"
docker build -f workers/media_forensics_service/Dockerfile -t vdoai-forensics .
docker volume create vdoai-forensics-data
docker run --rm --user 0:0 -p 8080:8080 -e VDOAI_WORKER_SHARED_SECRET=$env:VDOAI_WORKER_SHARED_SECRET -e VDOAI_APPDEPLOY_API_HOSTS=api-v2.appdeploy.ai -v vdoai-forensics-data:/data --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --security-opt no-new-privileges --pids-limit 64 --memory 2g --cpus 2 vdoai-forensics
```

Linux/macOS:

```bash
export VDOAI_WORKER_SHARED_SECRET='set-a-random-secret-of-at-least-32-characters'
docker build -f workers/media_forensics_service/Dockerfile -t vdoai-forensics .
docker volume create vdoai-forensics-data
docker run --rm --user 0:0 -p 8080:8080 \
  -e VDOAI_WORKER_SHARED_SECRET="$VDOAI_WORKER_SHARED_SECRET" \
  -e VDOAI_APPDEPLOY_API_HOSTS=api-v2.appdeploy.ai \
  -v vdoai-forensics-data:/data \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID \
  --security-opt no-new-privileges --pids-limit 64 \
  --memory 2g --cpus 2 \
  vdoai-forensics
```

Check readiness with GET http://localhost:8080/readyz. The worker needs outbound HTTPS access to the configured AppDeploy API host and approved object-storage hosts. Do not expose the service publicly without TLS, firewall restrictions and a high-entropy shared secret.

## Environment

- VDOAI_WORKER_SHARED_SECRET — required; use the same secret in AppDeploy's backend secret store.
- VDOAI_WORKER_DATA_DIR — defaults to /tmp/vdoai-media-forensics for local development. The Docker image sets /data; mount a persistent disk there for any hosted environment.
- VDOAI_APPDEPLOY_API_HOSTS — comma-separated exact callback/source-gateway hosts; defaults to api-v2.appdeploy.ai.
- VDOAI_STORAGE_HOST_SUFFIXES — allowed HTTPS object-storage suffixes; defaults to .amazonaws.com,.appdeploy.ai.
- VDOAI_CALLBACK_REPORT_RETENTION_SECONDS — how long a locally saved report is retained when callback delivery remains failed; defaults to 604800 seconds (7 days), with a one-hour minimum.
- VDOAI_TERMINAL_JOB_RETENTION_SECONDS — how long terminal SQLite job rows are retained; defaults to 2592000 seconds (30 days), with a one-hour minimum.
- VDOAI_MAX_PENDING_JOBS — maximum queued plus currently running jobs; defaults to 100.
- VDOAI_MAX_PENDING_BYTES — maximum combined bytes represented by queued plus running jobs; defaults to 10737418240 (10 GiB), with a minimum equal to the per-job size cap.

Use exactly one Uvicorn worker per container. The entrypoint initializes the mounted data directories and, when a platform starts the container as root for volume permissions, drops to UID 10001 before launching Uvicorn and FFprobe. For Railway, set `RAILWAY_RUN_UID=0` so the entrypoint can initialize the root-mounted volume; do not remove the privilege drop. See [the Railway worker deployment guide](../../docs/RAILWAY_WORKER_DEPLOYMENT.md). The SQLite-backed queue serializes claims across process restarts when the same persistent volume is retained. For horizontal scale, migrate the queue to a shared durable database/queue and use one worker process per isolated volume.

## Security and operational limitations

- The worker does not accept arbitrary filesystem paths or caller-supplied shell commands.
- Media containers, tags and stream metadata are untrusted input. The runtime uses the signed upstream FFprobe 9.1 build with network protocols, decoders, encoders, filters and muxers disabled; it runs as an unprivileged user in a constrained container. Keep the base image and FFprobe release current, and add hardened seccomp/AppArmor, egress policy, disk quotas, resource limits and monitoring before production use.
- The service does not decrypt DRM, guess keys, extract arbitrary attachments, detect steganography, determine deepfakes, or certify authenticity.
- The application-maintained event log is not a certified or independently tamper-proof forensic chain of custody.
- A SHA-256 match establishes byte consistency between upload, transfer and inspection; it does not establish that the recording itself is genuine.
- Worker reports can contain device metadata and location tags. Store and share them only for an authorized purpose.
- The job queue and report files require persistent storage. Ephemeral container filesystems are not supported. A local retention thread runs hourly: callback-failed report files are removed after 7 days, and terminal queue rows (including completed, failed, cancelled, expired and callback-expired) are pruned after 30 days. Active jobs are never pruned. The AppDeploy-side scheduled sweep separately expires staged source objects; it does not delete private reports. These defaults are operational safeguards, not a user-configurable retention UI.
