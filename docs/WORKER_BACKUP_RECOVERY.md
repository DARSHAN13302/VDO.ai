# VDO.ai worker backup and recovery runbook

This runbook covers the separate FastAPI/FFprobe worker's **operational state**: its SQLite queue and locally retained callback-recovery reports. It does not back up the React frontend, AppDeploy account records, Gemini provider objects, or staged originals stored by AppDeploy.

## What is backed up

The worker image includes `/app/maintenance.py`, a standard-library maintenance CLI:

- `backup` uses SQLite's online-backup API to produce a transactionally consistent snapshot while the worker can remain online. It does not copy the live database file or its WAL/SHM sidecars.
- `backup` includes only report files whose names match the worker's job-ID naming convention in `/data/reports`.
- `verify` checks the archive structure, rejects symbolic/hard links and unsafe paths, validates report hashes and verifies the SQLite database with `PRAGMA integrity_check`.
- `restore` validates the same data and restores into a **new directory that must not already exist**. It refuses to overwrite a directory or existing worker data.
- `/data/work` is intentionally excluded. It contains transient inspection inputs and scratch files, not a durable backup source.

The SQLite file is operational queue state. The AppDeploy backend's account-bound media/job records remain the system of record. The archive includes queued/running job envelopes and callback-recovery reports; it does not contain source media bytes. On worker restart, in-flight worker states are re-queued by the service's startup recovery. A restored queue still requires AppDeploy and the original staged source chunks to remain available.

## Backup requirements

1. Keep the worker data volume persistent and use a separate, access-controlled backup destination.
2. Use encrypted storage or encrypt the archive before it leaves the trusted host. The CLI creates a gzip archive, **not an encrypted archive**. File mode is restricted to owner read/write (0600), but that is not a substitute for encrypted storage, IAM/RBAC, private networking or key management.
3. Protect these backups as sensitive data. Job envelopes contain media/account references and callback URLs, while reports may contain technical device/container metadata.
4. Back up at least daily for a continuously used worker and before worker image, storage or database changes. Choose a tighter interval only after estimating queue churn, retention and storage cost. This repository does not yet configure a cloud backup scheduler or off-site backup destination.
5. Keep multiple dated generations in a separate backup volume or encrypted object store. Do not put archive files in Git, GitHub Actions artifacts, a public bucket or the worker's disposable `/tmp` directory.
6. Run a restore drill into a separate volume at least before production cutover and after changing the backup format.

## CLI usage

Run these commands inside the worker image as its non-root UID (10001). Mount the durable worker volume at `/data` and a separate private backup volume at `/backups`.

Create a dated archive from Linux:

```bash
backup_name="vdoai-worker-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
python /app/maintenance.py backup \
  --data-dir /data \
  --output "/backups/$backup_name"
```

Verify an existing archive:

```bash
python /app/maintenance.py verify \
  --archive /backups/vdoai-worker-20261215T060000Z.tar.gz
```

Restore to a new directory on a recovery volume:

```bash
python /app/maintenance.py restore \
  --archive /backups/vdoai-worker-20261215T060000Z.tar.gz \
  --data-dir /restore/worker-data
```

The `restore` command fails when `/restore/worker-data` already exists. Inspect the returned JSON, confirm `integrity_check` is `ok`, and verify the queue/report counts before directing any worker at the restored directory.

For a Docker-hosted worker, mount the existing worker volume read-only and the backup destination separately when running an online backup utility container:

```bash
docker run --rm --user 10001:10001 \
  --mount type=volume,src=vdoai-forensics-data,dst=/data,readonly \
  --mount type=volume,src=vdoai-backups,dst=/backups \
  --entrypoint python vdoai-forensics \
  /app/maintenance.py backup --data-dir /data \
  --output /backups/vdoai-worker-$(date -u +%Y%m%dT%H%M%SZ).tar.gz
```

Verify the archive using the same image and backup volume. For a restore drill, mount a **different, empty** recovery volume at `/restore`, then use the restore command above. Do not attach a single-writer persistent volume to multiple worker replicas; the queue is still SQLite-backed and the service is a single-replica design.

## Recovery procedure

1. Preserve the original worker volume and the latest known-good backup. Do not delete or format the original volume during triage.
2. Provision a replacement persistent volume and mount it at a temporary recovery path.
3. Run `verify` against the selected archive. If it fails, retain that archive for diagnosis and try an earlier generation.
4. Run `restore` into a new path on the replacement volume. Check the reported SQLite integrity, job count and report count.
5. Keep the worker stopped while switching its configured data path or persistent-volume claim. Never point a running worker at a directory being restored.
6. Start exactly one worker instance using the restored directory, then check `/healthz`, `/readyz`, authenticated aggregate metrics, queued-job progression and callback retries.
7. Compare recovered jobs with AppDeploy's account/job records. Confirm that the source chunks referenced by any re-queued job still exist and can be fetched. Re-upload media or restart the analysis through the normal authenticated flow when the provider source has expired.
8. Retain the original volume and backup until the restored worker has passed the acceptance checks. Delete old media, reports or volumes only through the documented retention and deletion process.

## Restore limitations and operational controls

- This archive does not restore AppDeploy's `media_usage` records, Gemini provider-side uploads, user media on client devices, secrets, DNS, TLS certificates, Kubernetes configuration or cloud identity.
- A report not retained in the worker's `reports` directory is not in the archive. Reports already committed to AppDeploy are managed separately.
- `/data/work` and any media currently being analyzed are not archived. An in-progress job is recovered from the queue envelope, and the worker requests source chunks again through the authenticated AppDeploy gateway.
- Backups are not tamper-proof evidence, an immutable chain of custody, or a guarantee that all external dependencies are still available.
- Do not restore a stale queue and assume every source is still valid. Reconcile job status, retention expiry, cancellation state and source availability with AppDeploy.
- Keep the one-replica limit until the SQLite queue is replaced by a shared durable queue/database with job leases and coordinated idempotency.

## Validation

Automated coverage lives in `workers/media_forensics_service/test_maintenance.py` and runs with the existing worker test workflow:

```bash
PYTHONPATH=workers/media_forensics:workers/media_forensics_service \
  python -m unittest discover -s workers/media_forensics_service -v
```

The tests cover queue/report preservation, snapshot independence from later source-database changes, omission of transient work files, refusal to overwrite existing restore targets, rejection of unexpected reports and archive path traversal, and report-checksum validation.
