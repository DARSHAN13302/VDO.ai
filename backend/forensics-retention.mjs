const ACTIVE_SOURCE_STATUSES = new Set(['queued', 'running', 'downloading', 'inspecting', 'publishing', 'cancel_requested']);
const TERMINAL_SOURCE_STATUSES = new Set(['completed', 'failed', 'cancelled', 'callback_failed', 'expired']);

/** Decide whether staged originals can be deleted without interrupting useful processing. */
export function decideForensicsSourceCleanup({ assetStatus, jobStatus, expiresAt, now = Date.now() }) {
  const activeJob = ACTIVE_SOURCE_STATUSES.has(jobStatus);
  if (assetStatus === 'deleted') {
    return { cleanup: true, reason: 'asset_deleted', expireActiveJob: activeJob, expireUploadSession: false };
  }
  if (TERMINAL_SOURCE_STATUSES.has(jobStatus)) {
    // callback_failed means FFprobe has already finished; only report delivery remains.
    return { cleanup: true, reason: 'job_terminal', expireActiveJob: false, expireUploadSession: false };
  }
  const expiry = Date.parse(expiresAt || '');
  if (Number.isFinite(expiry) && expiry <= now) {
    return { cleanup: true, reason: 'retention_expired', expireActiveJob: activeJob, expireUploadSession: assetStatus === 'uploading' && !jobStatus };
  }
  return { cleanup: false, reason: 'within_retention', expireActiveJob: false, expireUploadSession: false };
}

/** Only the deterministic per-asset prefix may be swept; never accept a caller-selected path. */
export function isExpectedForensicsSourcePrefix(prefix, assetId) {
  return typeof assetId === 'string'
    && /^asset_[a-f0-9]{32}$/.test(assetId)
    && prefix === 'vdoai-media-originals/' + assetId;
}
