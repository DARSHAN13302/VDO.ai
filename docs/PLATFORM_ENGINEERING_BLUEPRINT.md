# VDO.ai full-stack platform engineering blueprint

**Purpose:** turn the current product MVP and separately tested FFprobe worker into a secure, resilient, observable and evolvable media-intelligence platform without destabilizing the existing hosted application.

This document is the delivery contract for the engineering work. A capability is not production-ready merely because its source code exists: it must be tested, deployed in the intended environment, observable, recoverable and documented.

## 1. Architecture and ownership boundaries

### Current architecture

```text
Browser / PWA
  React 19 + TypeScript + Vite
  - conversation and media context
  - upload progress and sampled preview
  - user-selected explanation / perspective options
       |
       | authenticated HTTPS API
       v
AppDeploy application
  - hosted frontend and serverless backend
  - authentication and account-scoped media records
  - Gemini provider adapter
  - private object storage and signed URLs
  - hourly retention handler (repository source; not yet live)
       |
       +------> Gemini API (provider copy and AI analysis)
       |
       +------> private staged-original object storage
                     |
                     | short-lived signed chunk URLs
                     v
              FFprobe worker service
              FastAPI + SQLite + FFprobe
              - one worker process / one replica
              - persistent /data volume
              - callback to AppDeploy
```

AppDeploy currently owns the browser-facing application, authentication, API routes and account-scoped records. The Python worker is an isolated parser service. Do not claim the worker or retention cron is live until the relevant AppDeploy snapshot and worker endpoint have both been deployed and acceptance-tested.

### Target architecture, by maturity

| Layer | Initial production target | Scale-out target |
|---|---|---|
| Web / UI | React, TypeScript, Vite, PWA; accessible responsive workspace | CDN-delivered static frontend, versioned API client |
| Identity | AppDeploy authentication; owner check on every asset/job/report operation | OIDC/OAuth provider with MFA, tenant roles and audit |
| API | AppDeploy serverless API, typed contracts, idempotency, rate limits | API gateway/BFF and versioned service APIs |
| System of record | AppDeploy-managed database records | Managed PostgreSQL with migrations, tenant constraints and backups |
| Media storage | Private object storage, scoped short-lived URLs, checksum manifest | Versioned object store, multipart uploads, lifecycle policies and regional replication as required |
| Job execution | Single FastAPI worker, SQLite on persistent volume, bounded queue | Durable managed queue or PostgreSQL `SKIP LOCKED` queue, independent worker pools |
| Analysis | Gemini plus FFprobe inventory | Specialist ASR, OCR, scene, audio-event, provenance and timeline workers |
| Network edge | HTTPS endpoint, bearer-authenticated worker API, host allowlists | WAF/API gateway, private connectivity or tightly filtered ingress, egress proxy |
| Observability | Structured logs, readiness, aggregate worker metrics | OpenTelemetry traces, central metrics/logs, alerts and SLO dashboards |
| Deployment | PR checks and manually controlled platform releases | Signed immutable images, staging, canary/blue-green rollout and verified rollback |

The AppDeploy-hosted frontend and API are not being moved into Kubernetes by these worker manifests. Kubernetes is an optional hosting target for the separate worker only.

## 2. Frontend and user-experience requirements

The UI must make the lifecycle of media explicit and prevent accidental data loss.

- Distinguish **detach from this conversation**, **start a new chat**, **sign out**, **cancel scan**, and **delete uploaded media permanently**. Detach, new chat, sign out and cancel scan must never call the destructive media-deletion endpoint.
- Permanent deletion requires a confirmation dialog that lists affected provider media, staged originals, forensic reports and related job state. Keep the media attached if deletion cannot be confirmed.
- Display upload and processing states separately: selected, uploading, upload complete, queued, downloading, inspecting, publishing, completed, retryable failure, cancelled and expired.
- Never show a completed result until the server has committed the report and its ownership check has passed.
- Handle HTTP 429 with an actionable retry message and preserve the user's prompt and attached media.
- Do not silently discard text, settings or a completed upload when a new file is selected or a network call fails.
- Use accessible progress labels, keyboard-operable dialogs, focus management, status announcements and WCAG 2.2 AA review.
- Clearly label sampled preview versus full-media provider analysis versus deterministic FFprobe metadata. Do not imply that sampled frames are complete inspection.
- Keep account data available across sign-out and browser refresh; restore only metadata and authorized report references, never sensitive media bytes into persistent browser storage without explicit product design and consent.

### UX acceptance tests

1. Detaching an asset leaves its account record and provider file unchanged.
2. Starting a new chat does not call media deletion.
3. Signing out does not delete provider media, original chunks or reports.
4. Cancelling a delete confirmation leaves all data intact.
5. Cancel scan stops queued/running FFprobe work without deleting the uploaded provider copy or already-committed account report.
6. Confirming permanent deletion requests cancellation of an active FFprobe job before source objects and reports are removed.
6. A failed deletion leaves the UI attached and shows a truthful recovery message.
6. A retryable queue-full response preserves the file, prompt and user preferences.
7. A completed analysis remains visible after refresh and a new login by the same account.
8. A different account cannot view, poll, download or delete the asset/report.

## 3. API and service contracts

- Use typed request/response schemas, stable error codes and explicit API versions for externally consumed endpoints.
- Require authentication for user routes and constant-time shared-secret comparison for worker routes.
- Verify ownership and tenant scope on every asset, job, callback and report operation. Opaque IDs are not authorization.
- Use idempotency keys or deterministic operation IDs for upload completion, job submission, deletion and callback handling.
- Apply byte limits, timeouts, per-account quotas, concurrency bounds, rate limits and retry budgets at the server.
- Return `429` plus `Retry-After` for capacity exhaustion; return `503` only for temporary service unavailability.
- Treat callback delivery as at-least-once. The callback must be idempotent and reject stale, mismatched or deleted asset state.
- Redact bearer tokens, signed URLs, file contents, prompts and sensitive metadata from logs and error responses.
- Maintain compatibility tests between browser API contracts, AppDeploy routes and the worker's Pydantic request models.

## 4. Database and storage design

### Current ownership

AppDeploy `media_usage` records currently hold account-bound media metadata, usage records and forensic job/report metadata. The worker's SQLite database is operational queue state on its persistent volume; it is not the user's primary media database.

### Target logical entities

| Entity | Important fields / rules |
|---|---|
| `tenants` / `users` | Auth provider IDs, tenant membership and role; never copy provider credentials |
| `media_assets` | Asset ID, owner/tenant ID, original name, declared/detected type, byte size, SHA-256, object key, lifecycle state and retention deadline |
| `upload_parts` | Asset ID, part index, bytes, checksum, completion state; unique per asset and part |
| `analysis_jobs` | Job ID, asset ID, owner/tenant ID, status, stage, progress, attempt, idempotency key and timestamps |
| `analysis_artifacts` | Artifact ID, asset/job IDs, artifact kind, object key, hash, format and provenance |
| `analysis_events` | Append-only job state transitions with actor, timestamp and sanitized details |
| `audit_events` | Actor, action, target, timestamp, outcome and correlation ID |
| `retention_tasks` | Object prefix, deletion deadline, attempt count and last sanitized error |
| `usage_quotas` | Per-user/tenant file, storage, concurrent job and inference budget |

Enforce tenant/owner access in the service layer and, after PostgreSQL migration, with row-level security or equivalent database constraints. Index `(owner_id, asset_id)`, `(tenant_id, created_at)`, job status/created time and retention due time. Store media bytes in object storage, not SQL rows.

### Migration rules

- Do not replace the currently deployed AppDeploy database while the product is live.
- Introduce schema migrations and backward-compatible readers/writers before changing record shape.
- Back up and verify restore before data migration.
- Use an expand → migrate → verify → contract sequence; do not delete old columns or records in the same release that starts writing the new model.
- Make deletion a durable workflow: record the request, cancel jobs, remove provider and object-store copies, verify each result, retry failures and retain only a minimal deletion audit record.
- Keep retention policy explicit by data class; do not silently apply source-chunk TTL to completed reports or provider copies.

## 5. Cloud, network and runtime design

### Current single-worker profile

- One FastAPI/Uvicorn process per container.
- One queue consumer and one persistent local SQLite volume.
- Private source chunks downloaded using short-lived signed URLs.
- Allowlisted HTTPS callback/source-gateway hosts and allowed object-storage suffixes.
- Non-root FFprobe execution, bounded file size, parser timeout, queue admission limits and callback retries.

This is a single-node worker, not a horizontally scalable queue cluster. Do not add multiple replicas or an HPA while SQLite is the shared job queue.

### Network boundaries

- Browser → AppDeploy: HTTPS only; authentication/session protections; appropriate CORS, CSP and security headers.
- AppDeploy → worker: HTTPS, bearer secret, outbound destination policy and request timeouts.
- Worker → AppDeploy source gateway/callback: HTTPS only, exact hostname allowlist.
- Worker → object storage: HTTPS only, short-lived signed URL, no arbitrary redirect following and approved storage host suffixes.
- Worker parser process: no direct network access is required for FFprobe; do not let media metadata trigger external URL fetches.
- Kubernetes worker: ingress only through the chosen HTTPS ingress controller; deny other pod ingress and restrict egress to DNS and required HTTPS destinations. NetworkPolicy is effective only when the cluster CNI enforces it.

Use private networking or source-IP filtering when the hosting platform provides stable, supportable connectivity. Do not rely on an undocumented AppDeploy source IP allowlist.

## 6. Kubernetes adoption gate

Kubernetes is not the next mandatory step for the current MVP. The repository includes an optional single-replica worker baseline in `infra/kubernetes/base`.

Use it only after:
1. A reviewed worker image is published to a trusted registry and pinned by immutable digest.
2. A cluster, ingress controller, TLS certificate flow, storage class and NetworkPolicy-capable CNI are available.
3. A persistent volume is provisioned and verified writable by UID/GID 10001.
4. The external worker hostname is reachable over HTTPS by the AppDeploy backend.
5. Secret delivery is wired to an external secret manager or a protected cluster secret store with encryption at rest.
6. A staging acceptance test proves job submission, callback, signed report access, cancellation, deletion, retention and account isolation.

The manifests use one replica and a `Recreate` strategy because the current queue is SQLite-backed. No HPA is provided. Horizontal scale requires a shared durable queue/database, idempotent workers, distributed lease/recovery behavior, per-job locking and shared artifact storage first.

## 7. CI/CD and version-control gates

### Pull request gates

- Formatting, linting and TypeScript/Python static type checks.
- Frontend production build and backend route type checks.
- Unit, API contract, worker integration and representative media fixture tests.
- Kubernetes render and schema validation.
- Dependency/SCA, secret scan, SAST and container vulnerability scan.
- SBOM generation and license review.
- No production secrets in CI for untrusted pull-request code.
- All workflows use least-privilege `GITHUB_TOKEN` permissions and reviewed/pinned third-party actions.

### Release pipeline

1. Merge only after required checks and human review.
2. Create a versioned release from a reviewed commit.
3. Build the worker image once; tag with commit SHA and version.
4. Scan, generate SBOM, sign and publish immutable image digest.
5. Deploy to staging using the same digest intended for production.
6. Run smoke, API contract, upload-to-report, deletion and isolation acceptance tests.
7. Promote using a controlled rollout; monitor health, error rate, queue delay and cost.
8. Roll back to the previous image digest/config if checks fail. Do not roll back database schema destructively.

### Version control policy

- Keep `main` releasable; use short-lived feature branches and draft PRs for unfinished work.
- Protect `main`, require all CI gates, block force-push and require review for production/security-sensitive changes.
- Version API contracts and data migrations; tag release artifacts.
- Keep generated media, secrets, local state, environment files and large binaries out of Git.
- Attach a change log and rollback note to each release.

The current GitHub workflows validate source; they do not yet publish/deploy the worker or redeploy AppDeploy. Treat CI green as a code signal, not a production deployment signal.

## 8. DevSecOps and supply chain

- Threat-model upload, parsing, callbacks, reports, tenant boundaries, deletion and external-provider data flows.
- Pin Python/npm dependencies with committed lockfiles and review automated update PRs.
- Run dependency auditing, SAST, secret scanning, container scanning and IaC/Kubernetes policy checks on every PR.
- Publish an SBOM and sign released images; deploy by digest rather than mutable tag.
- Use short-lived CI identity/OIDC rather than long-lived cloud keys where supported.
- Store production credentials in encrypted platform/secret-manager storage; never in Git, CI artifacts, Docker build args or chat.
- Run FFprobe as non-root in read-only-root, constrained containers; impose CPU, memory, disk, process-count and time limits.
- Default-deny network policy; separately permit the ingress controller and necessary DNS/HTTPS egress.
- Test authorization, IDOR, cross-tenant access, SSRF, malformed files, decompression/resource exhaustion, replayed callbacks and deletion races.
- Keep audit logs and security alerts, but redact media, tokens, signed URLs and private metadata.

Security targets are engineering goals, not a claim of certification. Review `SECURITY.md` and `docs/THREAT_MODEL.md` on every material architecture change.

## 9. Reliability, observability and non-destructive operations

Define SLOs only after staging and production measurements. Initial operational indicators:

| Signal | What to measure |
|---|---|
| Availability | Successful authenticated API and worker readiness requests |
| Queue latency | Age of oldest queued job and queue-wait percentile |
| Processing | Per-stage duration, throughput and failure rate |
| Reliability | Callback retry count, stuck jobs, cleanup backlog and restart recovery |
| Storage | PVC/object storage capacity, failed deletions and retention age |
| Security | Unauthorized requests, ownership failures, secret/config drift and image findings |
| Cost | CPU/RAM hours, storage, egress, model tokens and per-tenant spend |

Every user-visible job should be recoverable after refresh. Store state server-side, use correlation IDs, persist idempotency keys, avoid double-submission and show retry/cancel states. Destructive actions must be explicit, confirmed and auditable. A failed cleanup must be visible and retryable rather than silently treated as success.

## 10. Delivery sequence

| Milestone | Deliverables | Exit criteria |
|---|---|---|
| 0. Safe UX and truthful state | Detach vs delete semantics, accessible confirmation, durable job state | Sign-out/new-chat/detach do not delete data; delete has explicit confirmation |
| 1. Core worker safety | Cancellation-aware FFprobe subprocess, job recovery, bounded resources | Repository source and deterministic worker tests cover cancellation; live delete/cancel race acceptance remains a deployment gate |
| 2. Cloud acceptance | Persistent worker endpoint, secrets, AppDeploy deployment and cron | End-to-end staging tests pass for two separate accounts |
| 3. CI/CD and DevSecOps | Lockfiles, SAST/SCA, secret scan, image scan, SBOM and signed image release | Release can be reproduced, scanned and rolled back by digest |
| 4. Data platform | Migrations, backup/restore, retention/deletion workflow | Restore drill, cross-account checks and deletion reconciliation pass |
| 5. Analysis pipeline | Media signatures, MediaInfo, OCR/ASR, scene/audio events and evidence timeline | Real-format corpus and timestamp alignment tests pass |
| 6. Scale architecture | Shared job queue/database, multi-worker leases, quotas and autoscaling | Load/chaos tests meet measured SLO and cost budget |
| 7. Kubernetes production | Managed cluster, ingress, TLS, secrets, storage, NetworkPolicy, rollout | Staging/production runbooks and recovery drills pass |

### Immediate priority

The immediate priority is not to move everything to Kubernetes. It is to protect user data, complete the worker lifecycle, deploy the already-tested worker path safely, and establish repeatable CI/CD and security gates. Add distributed infrastructure only when measured load or reliability requirements justify it.
