# VDO.ai staged-media retention policy

## Scope

This policy applies only to VDO.ai's private staged-original chunks used by the asynchronous FFprobe workflow, plus temporary files and callback-recovery reports on the separate worker. It does not automatically delete the file on the user's device or the separate media copy uploaded to Gemini. The existing user-requested media deletion path handles the Gemini file and private FFprobe report.

## Retention rules

| Data | Default retention | Cleanup trigger |
|---|---:|---|
| Staged source chunks for an upload that never starts FFprobe | 7 days from the last accepted upload chunk or scan start; an abandoned incomplete session expires 7 days from upload-session creation | Hourly AppDeploy retention cron |
| Staged source chunks for a terminal FFprobe job (completed, failed, cancelled, or callback delivery pending) | Removed by the next eligible sweep | Hourly AppDeploy retention cron |
| Staged source chunks whose deletion fails | Retained until a later successful retry; failures stay in the queue | Retried on later bounded queue-page sweeps (one page per hourly invocation) |
| Local worker report while callback delivery is failing | 7 days | Worker-local retention thread |
| Terminal local SQLite job row | 30 days | Worker-local retention thread |
| Private FFprobe report stored in AppDeploy | Until the owner deletes the media | Authenticated media deletion path |

Cancel scan is a non-destructive operation: it asks the worker to stop queued/running analysis but does not delete the Gemini/provider media copy or an already-committed AppDeploy report. Permanent media deletion is a separate, explicitly confirmed workflow.

Starting FFprobe extends the staged-source deadline to 7 days from the scan request. An active queued/running job that still exceeds this 7-day source deadline is marked expired in the AppDeploy database before cleanup. A stale incomplete upload session is marked expired before its staged objects are removed. That blocks further signed source-chunk URL issuance. The worker cancellation request is best-effort across network boundaries. In the worker, cancellation is checked between download parts and during SHA-256 hashing; the FFprobe subprocess is polled and terminated when cancellation is observed. The worker removes the temporary media and any uncommitted local report before marking the job cancelled. A callback that has already committed cannot be rolled back; the AppDeploy delete workflow remains responsible for deleting an already-stored report.

## Scheduling and bounds

cron.json schedules cleanupForensicsRetentionHandler hourly. The handler reads one page of at most 50 queue records per invocation and stores a continuation token. Each candidate is restricted to the exact deterministic prefix vdoai-media-originals/{assetId} and a maximum of 512 chunks (the current 1.5 GiB cap at 3 MiB per chunk). A page that indicates more than the permitted chunk count is not deleted. Database state is updated only after storage confirms deletion; if the database commit fails after object deletion, the retained queue record lets the next run reconcile the now-empty prefix and retry safely.

This is a bounded MVP cleanup worker, not a high-throughput lifecycle engine. At high upload volume, partitioned retention queues and storage-native lifecycle policies should replace full queue-page traversal. No retention policy is live in the currently hosted AppDeploy snapshot until the app is redeployed with this repository's cron.json and backend changes.

## Recovery and limitations

- Queue failures are recorded with a sanitized error code and retry count; the record is not discarded.
- Completed reports are not deleted by the staged-source sweep. This avoids silently changing report availability; an explicit user retention control is a separate product feature.
- A SHA-256 manifest proves byte consistency, not authenticity or origin.
- The worker uses a persistent volume for SQLite and callback-recovery reports. Losing that volume can lose retry state; this does not change the AppDeploy source-object retention deadline.
- This policy is implemented in source but has not yet been verified against live AppDeploy object storage or a deployed worker. CI validates the policy decisions and worker-local cleanup using deterministic tests; production acceptance still requires an end-to-end test and review of deletion logs.
