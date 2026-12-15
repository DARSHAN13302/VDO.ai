# Deploy the VDO.ai FFprobe worker on Railway

This guide deploys only the separate FastAPI worker. It does not redeploy the VDO.ai AppDeploy frontend/backend.

## Platform fit and cost

The worker is a persistent service, not a serverless function. Its current upload limit is 1.5 GiB and its tested container profile is 2 vCPU / 2 GiB RAM. The persistent volume stores SQLite job state, callback-recovery reports and in-progress work files.

Railway Free currently allows up to 1 vCPU, 0.5 GB RAM and a 0.5 GB volume; services can sleep after 5–10 minutes without outbound activity. That is not a suitable always-on configuration for this tested worker. Hobby is a $5/month minimum with $5 of usage included and permits a volume up to 5 GB. Actual CPU, RAM, storage and egress use determine the bill.

At the published rates, using the full 2-vCPU and 2-GB RAM allowance continuously for a full month plus a 5-GB volume would equate to about **$60.75/month before egress** (2 vCPU × $20 + 2 GB RAM × $10 + 5 GB volume × $0.15). This is a full-utilization ceiling estimate, not a fixed charge for the resource limits: Railway says compute is billed by the minute based on resources actually consumed, so idle CPU and actual memory usage can be lower. Hobby is a $5/month minimum with $5 usage included; usage above that increases the bill. The worker's actual idle memory, FFprobe peak memory and job-time CPU have not yet been measured on Railway. Given VDO.ai's cost-sensitive starting point, do not activate an always-on service until a real usage test and monthly budget are agreed.

Sources: [Railway free-plan limits](https://docs.railway.com/pricing/free-plan), [Railway plan limits and credits](https://docs.railway.com/pricing/plans), [Railway resource rates](https://docs.railway.com/pricing), and [Railway pricing](https://railway.com/pricing).

## Create the persistent service

The release workflow publishes `ghcr.io/darshan13302/vdoai-media-worker` from reviewed `main`. It records the commit tag, immutable digest, BuildKit provenance and SBOM. See [the worker image release policy](WORKER_IMAGE_RELEASE.md). Deploy the exact digest from a successful release job summary rather than relying on `latest`.

1. Connect Railway and create a new project/service from the GitHub repository `DARSHAN13302/VDO.ai`.
2. For a pre-merge validation deployment, select branch `feature/automatic-forensics-retention`. After PR #1 is merged, switch the service's source branch to `main`.
3. Keep the repository root as the service root directory.
4. In service Variables, set `RAILWAY_DOCKERFILE_PATH=workers/media_forensics_service/Dockerfile`. Railway documents this variable for a Dockerfile in a subdirectory. The root directory must remain the repository root so Docker build COPY paths continue to work.
5. Attach one persistent volume to the worker service with mount path `/data` and at least 5 GB capacity. Do not mount it under a different path; the Docker image sets `VDOAI_WORKER_DATA_DIR=/data`.
6. Set the service's memory to at least 2 GB and CPU to at least 2 vCPU for the existing 1.5 GiB limit. Use one replica and keep it running continuously; do not configure sleep-on-idle or a scheduled-job service type.
7. Configure the HTTP healthcheck path as `/readyz` and target port as `8080`. Generate an HTTPS domain for the service.
8. Set `RAILWAY_RUN_UID=0`. Railway mounts volumes as root. The image entrypoint uses this startup identity only to initialize the mount directory ownership, then executes Uvicorn and FFprobe as UID 10001. CI verifies the process and volume ownership after startup. Do not remove the privilege-drop entrypoint or run FFprobe as root.

Railway changed its configuration model: new services cannot use the legacy `railway.json` / `railway.toml` Config-as-Code format after its 2026-12-01 cutoff. This repository deliberately does not add a legacy config file; set the service's Dockerfile, resources, volume, healthcheck and networking using the Railway service settings or the current Railway IaC tool. See [Railway Infrastructure as Code](https://docs.railway.com/infrastructure-as-code).

## Worker environment variables

Set these as private service variables. Never put a real value in Git, Docker build arguments, source files, or public logs.

| Variable | Value |
|---|---|
| `VDOAI_WORKER_SHARED_SECRET` | High-entropy secret, at least 32 characters. The exact same value will be stored as AppDeploy secret `MEDIA_WORKER_SHARED_SECRET`. |
| `VDOAI_WORKER_DATA_DIR` | `/data` (already the Docker image default; set explicitly for clarity). |
| `VDOAI_APPDEPLOY_API_HOSTS` | `api-v2.appdeploy.ai` |
| `VDOAI_STORAGE_HOST_SUFFIXES` | `.amazonaws.com,.appdeploy.ai` |
| `VDOAI_CALLBACK_REPORT_RETENTION_SECONDS` | `604800` (7 days; default). |
| `VDOAI_TERMINAL_JOB_RETENTION_SECONDS` | `2592000` (30 days; default). |
| `RAILWAY_RUN_UID` | `0` (platform volume ownership bootstrap; application process then drops to UID 10001). |
| `RAILWAY_DOCKERFILE_PATH` | `workers/media_forensics_service/Dockerfile`. |

Do not set a fake or placeholder shared secret in production. The worker fails readiness if the shared secret is missing or shorter than 32 characters.

## Verify the worker before connecting AppDeploy

Once Railway reports the service healthy and has generated an HTTPS domain, verify:

```text
GET https://<railway-worker-domain>/readyz
Expected: {"status":"ready","queue":"sqlite"}
```

`/healthz` and `/readyz` are liveness/readiness checks. Every `/v1/*` endpoint requires `Authorization: Bearer <shared-secret>`. The HTTPS domain is publicly reachable, but unauthenticated callers cannot enqueue jobs, poll private job IDs, retry callbacks or cancel jobs.

Check logs for:
- Uvicorn listening on port 8080.
- No permission errors in `/data`.
- A successful `/readyz` health check.
- FFprobe available inside the container.

## Bind AppDeploy secrets

Only after the worker has a verified HTTPS domain, create the following encrypted AppDeploy backend secrets for app `vidscope-ai-al7ecb`:

| AppDeploy secret | Value |
|---|---|
| `MEDIA_WORKER_URL` | Worker HTTPS origin, without a trailing slash. |
| `MEDIA_WORKER_SHARED_SECRET` | Exactly the same secret as `VDOAI_WORKER_SHARED_SECRET` in Railway. |
| `MEDIA_WORKER_CALLBACK_BASE_URL` | `https://api-v2.appdeploy.ai/app/vidscope-ai-al7ecb`. |

Enter secret values only into Railway's private Variables UI and AppDeploy's encrypted secret-entry UI. Never paste them into chat or GitHub. Bind these entries to the existing AppDeploy app; do not create a second VDO.ai app.

The AppDeploy source changes and hourly retention cron in PR #1 must also be merged and deployed before new uploads start staging original chunks. The hosted app's current snapshot is older and does not yet include these routes or the cron.

## End-to-end acceptance test

Use a short, non-sensitive MP4 (2–5 seconds, small file size) for the first live test.

1. Confirm AppDeploy `GET /api/provider/status` reports `forensicsConfigured: true`.
2. Upload the test MP4 from a fresh session. Confirm the upload response indicates original-byte staging is enabled.
3. Start the FFprobe scan. Confirm the job is accepted with HTTP 202 and progresses from queued to running to completed.
4. Confirm the private report is saved, its SHA-256 and summary are displayed, and a short-lived signed report URL opens only for the owning account.
5. Confirm terminal source-chunk cleanup completes and the retention queue entry is removed.
6. Delete the media. Confirm the Gemini file, private report and any remaining staged source chunks are deleted.
7. Inspect Railway logs and AppDeploy logs for errors; run a second upload from a different account to test ownership isolation.

Do not use personal, confidential or sensitive video for the first test. A successful synthetic FFprobe CI smoke test is not a substitute for this live AppDeploy-storage and callback acceptance test.

## Rollback

If the worker becomes unhealthy, stop the worker service or remove/replace the three AppDeploy `MEDIA_WORKER_*` secrets. Gemini media analysis remains available; file-level FFprobe staging will be disabled for newly created upload sessions. Do not delete the persistent volume until queued jobs and callback-recovery reports have been reviewed.
