export type ForensicsSourceCleanupDecision = {
  cleanup: boolean;
  reason: 'asset_deleted' | 'job_terminal' | 'retention_expired' | 'within_retention';
  expireActiveJob: boolean;
  expireUploadSession: boolean;
};
export function decideForensicsSourceCleanup(input: {
  assetStatus: string;
  jobStatus: string;
  expiresAt?: string;
  now?: number;
}): ForensicsSourceCleanupDecision;
export function isExpectedForensicsSourcePrefix(prefix: string, assetId: string): boolean;
