import {buildPerspectivePlan,type PerspectiveFocus} from './perspective-planner.mjs';
import { decideForensicsSourceCleanup, isExpectedForensicsSourcePrefix } from './forensics-retention.mjs';
import {
  ai,
  db,
  error,
  increment,
  json,
  requireAuth,
  router,
  secrets,
  storage,
} from '@appdeploy/sdk';

type FrameInput = { timestamp: string; data: string; mimeType: string };
type AudioInput = { data: string; mimeType: string };
type ChatBody = {
  prompt?: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  frames?: FrameInput[];
  audio?: AudioInput | null;
  mediaName?: string;
  mediaDuration?: number;
  mediaWidth?: number;
  mediaHeight?: number;
};
type AnalysisPlanBody = { assetId?:string; query?:string; perspectiveFocus?:string; };
type ForensicsJobRecord = {
  id: string;
  jobId: string;
  type: 'media_forensics_job';
  assetId: string;
  ownerId: string;
  status: string;
  stage: string;
  sourceStoragePrefix: string;
  chunkCount: number;
  chunkBytes: number;
  chunkSha256: string[];
  totalBytes: number;
  mimeType: string;
  originalName: string;
  progressBytes: number;
  createdAt: string;
  updatedAt: string;
  chainOfCustodyEvents: Array<Record<string, unknown>>;
  reportPath?: string;
  reportSha256?: string;
  reportBytes?: number;
  reportSummary?: Record<string, unknown>;
  errorCode?: string;
  sourceCleanupStatus?: string;
  cancelRequestedAt?: string;
};
type ForensicsRetentionRecord = {
  id: string;
  type: 'forensics_retention_item';
  assetId: string;
  ownerId: string;
  sourceStoragePrefix: string;
  createdAt: string;
  expiresAt: string;
  attempts?: number;
};
type ForensicsRetentionCheckpoint = { id: string; type: 'control'; nextToken?: string; updatedAt?: string };
type ForensicsResultBody = {
  jobId?: string;
  status?: string;
  sourceSha256?: string;
  sourceBytes?: number;
  verifiedChunkCount?: number;
  errorCode?: string;
  report?: Record<string, unknown>;
};
type ForensicsWorkerConfig = {
  workerUrl: string;
  sharedSecret: string;
  callbackBaseUrl: string;
};
type MediaBody = {
  displayName?: string;
  mimeType?: string;
  sizeBytes?: number;
  assetId?: string;
  fileName?: string;
  mediaUrl?: string;
  prompt?: string;
  previousInteractionId?: string;
  interactionId?: string;
};

type MediaAssetRecord = {
  assetId: string;
  type: 'media_asset';
  ownerId: string;
  originalName: string;
  providerDisplayName?: string;
  providerUploadUrl?: string;
  uploadOffset?: number;
  mimeType: string;
  sizeBytes: number;
  status: string;
  providerFileName?: string;
  sourceUrl?: string;
  lastInteractionId?: string;
  sourceStoragePrefix?: string;
  sourceStoredOffset?: number;
  sourceChunkCount?: number;
  sourceChunkHashes?: string[];
  sourceUploadCompletedAt?: string;
  sourceRetentionStatus?: string;
  forensicsJobId?: string;
  forensicsStatus?: string;
  forensicsReportPath?: string;
  forensicsReportSha256?: string;
  forensicsSummary?: Record<string, unknown>;
  forensicsEvidence?: Record<string, boolean>;
  createdAt: string;
  updatedAt?: string;
};

const MAX_PROMPT_LENGTH = 6000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 1536 * 1024 * 1024;
const MAX_MEDIA_CHUNK_BYTES = 3 * 1024 * 1024;
const FORENSICS_RETENTION_TABLE = 'vdoai_forensics_retention_queue';
const FORENSICS_RETENTION_CHECKPOINT_ID = 'vdoai_retention_checkpoint';
const FORENSICS_SOURCE_RETENTION_DAYS = 7;
const FORENSICS_RETENTION_PAGE_SIZE = 50;
const FORENSICS_MAX_CHUNKS = Math.ceil(MAX_MEDIA_UPLOAD_BYTES / MAX_MEDIA_CHUNK_BYTES);
const MEDIA_MODEL = 'gemini-3.8-flash';

function decodedSize(base64: string): number {
  const clean = base64.replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  return Math.floor((clean.length * 3) / 4) -
    (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0);
}

function safeMime(value: string, allowed: string[]): boolean {
  return allowed.includes(value.toLowerCase());
}

function isValidFileName(name: string): boolean {
  return /^files\/[a-zA-Z0-9-]{1,40}$/.test(name);
}

function isValidInteractionId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{10,240}$/.test(id);
}

function createAssetId(): string {
  return 'asset_' + crypto.randomUUID().replace(/-/g, '');
}

function isValidAssetId(id: string): boolean {
  return /^asset_[a-f0-9]{32}$/.test(id);
}

async function getOwnedAsset(assetId: string, userId: string): Promise<MediaAssetRecord | null> {
  if (!isValidAssetId(assetId)) return null;
  const [asset] = await db.get<MediaAssetRecord>('media_usage', [assetId], { consistent: true });
  if (!asset || asset.assetId !== assetId || asset.type !== 'media_asset' || asset.ownerId !== userId || asset.status === 'deleted') {
    return null;
  }
  return asset;
}

function isSafeYouTubeId(value: string): boolean {
  if (value.length < 6 || value.length > 20) return false;
  return [...value].every(char => {
    const code = char.charCodeAt(0);
    return (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || char === '_' || char === '-';
  });
}

function getUrlMedia(urlValue: string): { uri: string; mimeType: string } | null {
  try {
    const url = new URL(urlValue);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;

    // Only the official YouTube hostnames are forwarded to the media provider.
    // Other media files should be uploaded directly from the user's device.
    const host = url.hostname.toLowerCase();
    const youtubeHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtu.be'];
    if (!youtubeHosts.includes(host)) return null;

    const pathParts = url.pathname.split('/').filter(Boolean);
    let videoId = '';
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      videoId = pathParts.length === 1 ? pathParts[0] : '';
    } else if (url.pathname === '/watch') {
      videoId = url.searchParams.get('v') || '';
    } else if (pathParts.length === 2 && ['shorts', 'live', 'embed'].includes(pathParts[0])) {
      videoId = pathParts[1];
    }

    if (!isSafeYouTubeId(videoId)) return null;
    // Persist only the canonical video ID, never tracking or signed query values.
    const canonicalUrl = new URL('https://www.youtube.com/watch?v=' + encodeURIComponent(videoId));
    return { uri: canonicalUrl.toString(), mimeType: 'video/mp4' };
  } catch {
    return null;
  }
}

async function fetchTimed(url: string, init: RequestInit, timeoutMs = 24000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readGeminiKey(): Promise<string | null> {
  try {
    const key = await secrets.readSecret('GEMINI_API_KEY');
    return typeof key === 'string' && key.trim() ? key.trim() : null;
  } catch {
    return null;
  }
}

async function readForensicsWorkerConfig(): Promise<ForensicsWorkerConfig | null> {
  try {
    const [workerUrlRaw, sharedSecret, callbackBaseRaw] = await Promise.all([
      secrets.readSecret('MEDIA_WORKER_URL'),
      secrets.readSecret('MEDIA_WORKER_SHARED_SECRET'),
      secrets.readSecret('MEDIA_WORKER_CALLBACK_BASE_URL'),
    ]);
    const workerUrl = new URL(workerUrlRaw.trim());
    const callbackBase = new URL(callbackBaseRaw.trim());
    if (workerUrl.protocol !== 'https:' || workerUrl.username || workerUrl.password
      || workerUrl.search || workerUrl.hash || !workerUrl.hostname) return null;
    if (callbackBase.protocol !== 'https:' || callbackBase.username || callbackBase.password
      || callbackBase.search || callbackBase.hash
      || !(callbackBase.hostname.toLowerCase() === 'appdeploy.ai' || callbackBase.hostname.toLowerCase().endsWith('.appdeploy.ai'))) return null;
    if (sharedSecret.trim().length < 32) return null;
    return {
      workerUrl: workerUrl.origin + workerUrl.pathname.replace(/\/+$/, ''),
      sharedSecret: sharedSecret.trim(),
      callbackBaseUrl: callbackBase.origin + callbackBase.pathname.replace(/\/+$/, ''),
    };
  } catch {
    return null;
  }
}

async function readForensicsWorkerSecret(): Promise<string | null> {
  try {
    const secret = await secrets.readSecret('MEDIA_WORKER_SHARED_SECRET');
    return secret.trim().length >= 32 ? secret.trim() : null;
  } catch {
    return null;
  }
}

function constantTimeTextEqual(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let i = 0; i < length; i += 1) {
    difference |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return difference === 0;
}

function workerAuthorized(event: unknown, secret: string): boolean {
  if (!event || typeof event !== 'object') return false;
  const headers = (event as Record<string, unknown>).headers;
  if (!headers || typeof headers !== 'object') return false;
  const values = headers as Record<string, unknown>;
  const authorization = Object.entries(values).find(([name]) => name.toLowerCase() === 'authorization')?.[1];
  return typeof authorization === 'string'
    && constantTimeTextEqual(authorization.trim(), 'Bearer ' + secret);
}

async function sha256Hex(value: Uint8Array): Promise<string> {
  const copy = new Uint8Array(value);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer as ArrayBuffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function forensicsChunkPath(prefix: string, index: number): string {
  return prefix + '/chunk-' + String(index).padStart(6, '0') + '.bin';
}

function expectedChunkLength(totalBytes: number, index: number): number {
  return Math.min(MAX_MEDIA_CHUNK_BYTES, totalBytes - index * MAX_MEDIA_CHUNK_BYTES);
}

function isActiveForensicsStatus(status: string): boolean {
  return ['queued', 'running', 'downloading', 'inspecting', 'publishing', 'callback_failed', 'cancel_requested'].includes(status);
}

export const cleanupForensicsRetentionHandler = async (event: {
  type: 'cron'; name: string; invocationId: string; payload?: Record<string, unknown>;
  scheduledTime: string; invokedTime: string;
}) => {
  const now = new Date();
  const nowIso = now.toISOString();
  let processed = 0;
  let cleaned = 0;
  let failed = 0;
  try {
    // The dedicated queue contains only assets whose originals were staged for FFprobe.
    await db.tx.add(FORENSICS_RETENTION_TABLE, [{
      id: FORENSICS_RETENTION_CHECKPOINT_ID, type: 'control', updatedAt: nowIso,
    }]);
    const [checkpoint] = await db.get<ForensicsRetentionCheckpoint>(
      FORENSICS_RETENTION_TABLE, [FORENSICS_RETENTION_CHECKPOINT_ID], { consistent: true },
    );
    const page = await db.list<Record<string, unknown>>(FORENSICS_RETENTION_TABLE, {
      limit: FORENSICS_RETENTION_PAGE_SIZE,
      ...(checkpoint?.nextToken ? { nextToken: checkpoint.nextToken } : {}),
      appdeploy_system_id: true,
    });
    const workerConfig = await readForensicsWorkerConfig();

    for (const raw of page.items) {
      if (raw.type !== 'forensics_retention_item') continue;
      const item = raw as unknown as ForensicsRetentionRecord & { __appdeploy_ddb_id: string };
      if (!item.assetId || !item.ownerId || !item.__appdeploy_ddb_id) continue;
      processed += 1;
      try {
        const [asset] = await db.get<MediaAssetRecord>('media_usage', [item.assetId], { consistent: true });
        const jobId = asset?.forensicsJobId || '';
        const [job] = jobId
          ? await db.get<ForensicsJobRecord>('media_usage', [jobId], { consistent: true })
          : [null];
        const decision = decideForensicsSourceCleanup({
          assetStatus: asset?.status || '',
          jobStatus: job?.status || '',
          expiresAt: item.expiresAt,
          now: now.getTime(),
        });
        if (!decision.cleanup) continue;

        const sourcePrefix = item.sourceStoragePrefix;
        if (!isExpectedForensicsSourcePrefix(sourcePrefix, item.assetId)) {
          throw new Error('retention_source_prefix_invalid');
        }

        // Freeze expired active jobs and incomplete upload sessions before touching storage.
        const expireActiveJob = Boolean(decision.expireActiveJob && job && job.ownerId === item.ownerId && job.assetId === item.assetId);
        const freezeExpiredSource = Boolean(decision.reason === 'retention_expired' && asset
          && asset.ownerId === item.ownerId && asset.assetId === item.assetId && asset.status !== 'deleted');
        const freezeOperations = [] as ReturnType<typeof db.tx.delete>[];
        if (expireActiveJob) {
          freezeOperations.push(db.tx.update('media_usage', [{
            id: job!.jobId,
            record: {
              status: 'expired', stage: 'expired', errorCode: 'source_retention_expired',
              sourceCleanupStatus: 'pending', updatedAt: new Date().toISOString(),
            },
            if: { ownerId: item.ownerId, assetId: item.assetId, status: job!.status },
          }], { patch: true }));
        }
        if (freezeExpiredSource && asset) {
          const assetRecord: Record<string, unknown> = {
            forensicsStatus: 'expired', sourceRetentionStatus: decision.reason, updatedAt: new Date().toISOString(),
          };
          // Stop an abandoned Gemini upload session before deleting any staged chunk.
          if (decision.expireUploadSession) assetRecord.status = 'expired';
          freezeOperations.push(db.tx.update('media_usage', [{
            id: item.assetId,
            record: assetRecord,
            if: {
              ownerId: item.ownerId,
              type: 'media_asset',
              status: asset.status,
              sourceStoragePrefix: sourcePrefix,
              sourceStoredOffset: Number(asset.sourceStoredOffset || 0),
            },
          }], { patch: true }));
        }
        if (freezeOperations.length) {
          const frozen = await db.transact(freezeOperations);
          if (frozen.some(result => !result[0])) throw new Error('retention_state_changed');
        }
        if (expireActiveJob && workerConfig) {
          await fetchTimed(workerConfig.workerUrl + '/v1/jobs/' + encodeURIComponent(job!.jobId), {
            method: 'DELETE',
            headers: { Authorization: 'Bearer ' + workerConfig.sharedSecret },
          }, 12000).catch(() => null);
        }

        const listed = await storage.list({ prefix: sourcePrefix + '/', limit: FORENSICS_MAX_CHUNKS + 1 });
        if (listed.nextToken || listed.paths.length > FORENSICS_MAX_CHUNKS) {
          throw new Error('retention_source_object_limit_exceeded');
        }
        const paths = listed.paths.filter(path => path.startsWith(sourcePrefix + '/'));
        if (paths.length !== listed.paths.length) throw new Error('retention_source_path_mismatch');
        if (paths.length) {
          const deleted = await storage.delete(paths);
          if (deleted.length !== paths.length || deleted.some(value => value !== true)) {
            throw new Error('retention_storage_delete_incomplete');
          }
        }

        const cleanedAt = new Date().toISOString();
        const operations = [] as ReturnType<typeof db.tx.delete>[];
        if (asset && asset.ownerId === item.ownerId && asset.assetId === item.assetId
          && asset.sourceStoragePrefix === sourcePrefix) {
          const assetRecord: Record<string, unknown> = {
            sourceStoragePrefix: undefined,
            sourceStoredOffset: undefined,
            sourceChunkCount: undefined,
            sourceChunkHashes: undefined,
            sourceRetentionStatus: decision.reason,
            updatedAt: cleanedAt,
          };
          if (expireActiveJob) assetRecord.forensicsStatus = 'expired';
          operations.push(db.tx.update('media_usage', [{
            id: item.assetId, record: assetRecord,
            if: {
              ownerId: item.ownerId,
              type: 'media_asset',
              status: freezeExpiredSource && decision.expireUploadSession ? 'expired' : asset.status,
              sourceStoragePrefix: sourcePrefix,
              sourceStoredOffset: Number(asset.sourceStoredOffset || 0),
            },
          }], { patch: true }));
        } else if (asset && expireActiveJob && asset.ownerId === item.ownerId && asset.assetId === item.assetId) {
          operations.push(db.tx.update('media_usage', [{
            id: item.assetId,
            record: { forensicsStatus: 'expired', sourceRetentionStatus: decision.reason, updatedAt: cleanedAt },
            if: { ownerId: item.ownerId, type: 'media_asset' },
          }], { patch: true }));
        }
        if (job && job.ownerId === item.ownerId && job.assetId === item.assetId) {
          const jobRecord: Record<string, unknown> = {
            sourceStoragePrefix: undefined,
            chunkSha256: undefined,
            sourceCleanupStatus: 'completed',
            sourceCleanupAt: cleanedAt,
            updatedAt: cleanedAt,
          };
          operations.push(db.tx.update('media_usage', [{
            id: job.jobId, record: jobRecord,
            if: expireActiveJob
              ? { ownerId: item.ownerId, assetId: item.assetId, status: 'expired' }
              : { ownerId: item.ownerId, assetId: item.assetId, status: job.status },
          }], { patch: true }));
        }
        operations.push(db.tx.delete(FORENSICS_RETENTION_TABLE, [item.__appdeploy_ddb_id]));
        const committed = await db.transact(operations);
        if (committed.some(result => !result[0])) throw new Error('retention_commit_incomplete');
        cleaned += 1;
      } catch (cleanupError) {
        failed += 1;
        const code = cleanupError instanceof Error && /^[a-z0-9_]{1,80}$/.test(cleanupError.message)
          ? cleanupError.message : 'retention_cleanup_failed';
        await db.tx.update(FORENSICS_RETENTION_TABLE, [{
          id: item.__appdeploy_ddb_id,
          record: { attempts: Number(item.attempts || 0) + 1, lastCleanupAttemptAt: new Date().toISOString(), lastCleanupError: code },
          if: { ownerId: item.ownerId, assetId: item.assetId },
        }], { patch: true }).catch(() => []);
      }
    }

    await db.tx.update(FORENSICS_RETENTION_TABLE, [{
      id: FORENSICS_RETENTION_CHECKPOINT_ID,
      record: { nextToken: page.nextToken, updatedAt: new Date().toISOString(), lastProcessedCount: processed, lastCleanedCount: cleaned, lastFailedCount: failed },
      if: { type: 'control' },
    }], { patch: true });
    console.info('VDO.ai staged-source retention sweep', { invocationId: event.invocationId, processed, cleaned, failed });
  } catch {
    // Keep the cron invocation bounded and retry the same queue page on the next schedule.
    console.error('VDO.ai staged-source retention sweep failed before checkpoint advancement.');
  }
  return { statusCode: 200 };
};

function buildForensicsContext(asset: MediaAssetRecord): string {
  if (asset.forensicsStatus === 'completed' && asset.forensicsSummary) {
    return 'VDO.ai verified source-file inventory (FFprobe + SHA-256): '
      + JSON.stringify(asset.forensicsSummary)
      + '. The source SHA-256 verifies byte consistency, not recording authenticity. '
      + 'This inventory does not establish C2PA signatures, detect all tampering, inspect steganography, or decrypt protected tracks.';
  }
  return 'VDO.ai has not completed a server-side FFprobe and source SHA-256 inventory for this asset. '
    + 'Do not claim container/stream inspection, file hash verification, or chain-of-custody checks unless they appear in a supplied verified report.';
}

async function reserveDailyCounter(userId: string, field: 'uploads' | 'analyses', limit: number): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const safeUserId = userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 70);
  const id = safeUserId + '_' + day;
  await db.tx.add('media_usage', [{
    id,
    userId,
    day,
    uploads: 0,
    analyses: 0,
  }]);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const [record] = await db.get<Record<string, unknown>>('media_usage', [id], { consistent: true });
    if (!record) throw new Error('Usage counter could not be read.');
    const current = Number(record[field] ?? 0);
    if (!Number.isFinite(current) || current >= limit) return false;
    const [updated] = await db.tx.update('media_usage', [{
      id,
      record: { [field]: increment(1) },
      if: { [field]: current },
    }], { patch: true });
    if (updated) return true;
  }
  return false;
}

async function getGeminiFile(key: string, fileName: string): Promise<Record<string, unknown> | null> {
  if (!isValidFileName(fileName)) return null;
  const response = await fetchTimed(
    'https://generativelanguage.googleapis.com/v1beta/' + fileName,
    { method: 'GET', headers: { 'x-goog-api-key': key } },
  );
  if (!response.ok) throw new Error('Gemini file status request failed (' + response.status + ').');
  return await response.json() as Record<string, unknown>;
}

function extractInteractionText(value: Record<string, unknown>): string {
  if (typeof value.output_text === 'string' && value.output_text.trim()) return value.output_text.trim();
  const blocks: string[] = [];
  const steps = Array.isArray(value.steps) ? value.steps : [];
  for (const stepValue of steps) {
    if (!stepValue || typeof stepValue !== 'object') continue;
    const step = stepValue as Record<string, unknown>;
    if (step.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const blockValue of step.content) {
      if (!blockValue || typeof blockValue !== 'object') continue;
      const block = blockValue as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') blocks.push(block.text);
    }
  }
  const outputs = Array.isArray(value.outputs) ? value.outputs : [];
  for (const outputValue of outputs) {
    if (!outputValue || typeof outputValue !== 'object') continue;
    const output = outputValue as Record<string, unknown>;
    if (output.type === 'text' && typeof output.text === 'string') blocks.push(output.text);
  }
  return blocks.join('\n\n').trim();
}

async function createGeminiInteraction(key: string, payload: MediaBody, userId: string, asset: MediaAssetRecord) {
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) throw new Error('Enter a question of up to 6,000 characters.');

  const input: Array<Record<string, unknown>> = [];
  const technicalContext = buildForensicsContext(asset);
  const promptWithTechnicalContext = prompt + '\n\n' + technicalContext;
  let sourceLabel = '';

  if (payload.previousInteractionId) {
    if (!isValidInteractionId(payload.previousInteractionId) || payload.previousInteractionId !== asset.lastInteractionId) {
      throw new Error('This follow-up does not belong to the attached media conversation.');
    }
    input.push({
      type: 'text',
      text: 'Continue the same media conversation using the previously supplied video/audio context. Cite timestamps when the evidence supports them, distinguish observation from inference, and state uncertainty instead of inventing details. Use the verified technical inventory when present and distinguish it from AI observations. User request: ' + promptWithTechnicalContext,
    });
    sourceLabel = asset.originalName || 'Media conversation';
  } else if (asset.providerFileName) {
    const file = await getGeminiFile(key, asset.providerFileName);
    if (!file) throw new Error('The uploaded media file could not be found. Please upload it again.');
    if (file.state !== 'ACTIVE') {
      return {
        id: '',
        status: String(file.state || 'PROCESSING').toLowerCase(),
        fileState: file.state || 'PROCESSING',
        sourceLabel: String(file.displayName || 'Uploaded media'),
      };
    }
    const uri = typeof file.uri === 'string' ? file.uri : '';
    const mimeType = typeof file.mimeType === 'string' ? file.mimeType : '';
    if (!uri || !mimeType.startsWith('video/') && !mimeType.startsWith('audio/')) {
      throw new Error('Gemini returned invalid media metadata.');
    }
    const mediaType = mimeType.startsWith('video/') ? 'video' : 'audio';
    input.push({
      type: mediaType,
      uri,
      mime_type: mimeType,
      ...(mediaType === 'video' ? { processing: 'static' } : {}),
    });
    input.push({
      type: 'text',
      text: 'Analyse the complete supplied ' + mediaType + ' asset. Use timestamps where possible. For broad review requests, organize the answer as: (1) concise overview, (2) chronological scene or event timeline, (3) observed visual content and actions, (4) on-screen text when legible, (5) spoken content and approximate speaker turns when audible, (6) non-speech sounds, (7) links between audio and visual events, and (8) uncertainties and blind spots. Separate direct observations from inferences. Never invent details or overstate transcript accuracy. Use the verified VDO.ai technical inventory supplied separately. Do not claim C2PA signature validation, arbitrary attachment extraction, steganography scanning, encryption/DRM detection or decryption unless a specific tool result is supplied. Technical inventory: ' + promptWithTechnicalContext,
    });
    sourceLabel = asset.originalName || 'Uploaded media';
  } else if (asset.sourceUrl) {
    const source = getUrlMedia(asset.sourceUrl);
    if (!source) throw new Error('Use a public YouTube video URL or a direct HTTPS media-file URL ending in a supported video/audio extension. Instagram and TikTok share pages are not supported by this URL connector.');
    input.push({
      type: source.mimeType.startsWith('video/') ? 'video' : 'audio',
      uri: source.uri,
      mime_type: source.mimeType,
      ...(source.mimeType.startsWith('video/') ? { processing: 'static' } : {}),
    });
    input.push({
      type: 'text',
      text: 'Analyse the complete supplied media. Use timestamps where possible, distinguish observed/audible evidence from inference, and never invent details. User request: ' + promptWithTechnicalContext,
    });
    sourceLabel = 'Public media URL';
  } else {
    throw new Error('Attach a media file or provide a supported public URL first.');
  }

  // Reserve usage only after ownership, provider file state and source validation pass.
  const allowed = await reserveDailyCounter(userId, 'analyses', 12);
  if (!allowed) throw new Error('Daily AI analysis limit reached (12 requests per account). Try again tomorrow.');

  const sharedAllowed = await reserveDailyCounter('vidscope_public_shared', 'analyses', 40);
  if (!sharedAllowed) throw new Error('The shared daily AI capacity is currently full. Please try again tomorrow.');

  const hasAudioInput = input.some(item => item.type === 'audio');
  const requestBody: Record<string, unknown> = {
    model: MEDIA_MODEL,
    input,
    // Gemini background Interactions can reject audio modality; keep audio synchronous.
    background: !hasAudioInput,
    store: true,
  };
  if (payload.previousInteractionId) requestBody.previous_interaction_id = payload.previousInteractionId;

  let response = await fetchTimed(
    'https://generativelanguage.googleapis.com/v1beta/interactions',
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': key,
        'Content-Type': 'application/json',
        'Api-Revision': '2026-05-20',
      },
      body: JSON.stringify(requestBody),
    },
  );

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 900);
    if (response.status === 404 || /model.*not found|not supported/i.test(detail)) {
      requestBody.model = 'gemini-3.7-flash';
      response = await fetchTimed(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
        {
          method: 'POST',
          headers: {
            'x-goog-api-key': key,
            'Content-Type': 'application/json',
            'Api-Revision': '2026-05-20',
          },
          body: JSON.stringify(requestBody),
        },
      );
    } else {
      throw new Error('Gemini could not start this analysis (' + response.status + '). ' + detail.slice(0, 260));
    }
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error('Gemini could not start this analysis (' + response.status + '). ' + detail.slice(0, 220));
  }
  const result = await response.json() as Record<string, unknown>;
  const id = typeof result.id === 'string' ? result.id : '';
  if (!id || !isValidInteractionId(id)) throw new Error('Gemini did not return a valid interaction ID.');
  return {
    id,
    status: typeof result.status === 'string' ? result.status : 'in_progress',
    sourceLabel,
    answer: extractInteractionText(result),
  };
}

export const handler = router({
  'GET /api/_healthcheck': [
    async () => json({ message: 'VDO.ai API ready' }),
  ],
  'GET /api/provider/status': [
    async () => {
      try {
        const names = await secrets.listSecretNames();
        const forensicsConfigured = names.includes('MEDIA_WORKER_URL')
          && names.includes('MEDIA_WORKER_SHARED_SECRET')
          && names.includes('MEDIA_WORKER_CALLBACK_BASE_URL');
        return json({ geminiConfigured: names.includes('GEMINI_API_KEY'), forensicsConfigured });
      } catch {
        return json({ geminiConfigured: false, forensicsConfigured: false });
      }
    },
  ],
  'POST /api/analysis/plan': [
    requireAuth(),
    async ({body,user}) => {
      const payload=(body??{}) as AnalysisPlanBody;
      const assetId=typeof payload.assetId==='string'?payload.assetId:'';
      const query=typeof payload.query==='string'?payload.query.trim():'';
      const perspectiveFocus=typeof payload.perspectiveFocus==='string'?payload.perspectiveFocus:'automatic';
      if(!isValidAssetId(assetId)) return error('A valid attached media reference is required.',400);
      if(!query||query.length>MAX_PROMPT_LENGTH) return error('Enter a question of up to 6,000 characters.',400);
      const asset=await getOwnedAsset(assetId,user!.userId);
      if(!asset) return error('Media record not found for this account.',404);
      if(!asset.providerFileName&&!asset.sourceUrl) return error('The media provider input is not ready for perspective planning.',409);
      // Evidence comes only from the account-owned provider record, never client assertions.
      const availableEvidence=['provider_media_content'];
      if(asset.providerFileName) availableEvidence.push('original_media');
      if(asset.mimeType.startsWith('video/')) availableEvidence.push('provider_video_content');
      if(asset.mimeType.startsWith('audio/')) availableEvidence.push('provider_audio_content');
      if (asset.forensicsStatus === 'completed' && asset.forensicsEvidence) {
        for (const [evidenceType, available] of Object.entries(asset.forensicsEvidence)) {
          if (available === true && ['container_stream_inventory', 'sha256_manifest', 'chain_of_custody_record'].includes(evidenceType)) {
            availableEvidence.push(evidenceType);
          }
        }
      }
      try {
        return json(buildPerspectivePlan({query,availableEvidence,perspectiveFocus:perspectiveFocus as PerspectiveFocus}));
      } catch(err:unknown) {
        const detail=err instanceof Error?err.message:'Invalid perspective plan request.';
        return error(detail.slice(0,260),400);
      }
    },
  ],
  'POST /api/chat': [
    async ({ body }) => {
      const payload = (body ?? {}) as ChatBody;
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      if (!prompt) return error('Enter a message before sending.', 400);
      if (prompt.length > MAX_PROMPT_LENGTH) return error('Your message is too long.', 413);

      const history = Array.isArray(payload.messages)
        ? payload.messages.slice(-10).filter((item) =>
            item && (item.role === 'user' || item.role === 'assistant')
            && typeof item.content === 'string'
            && item.content.length <= MAX_PROMPT_LENGTH
          ).map((item) => ({ role: item.role, content: item.content }))
        : [];
      const frames = Array.isArray(payload.frames) ? payload.frames.slice(0, 5) : [];
      const images: Array<{ data: string; mimeType: string }> = [];
      let imageBytes = 0;

      for (const frame of frames) {
        if (!frame || typeof frame.data !== 'string' || !frame.data) return error('A video frame is invalid.', 400);
        if (!safeMime(frame.mimeType, ['image/jpeg', 'image/png', 'image/webp'])) return error('Unsupported frame image type.', 415);
        imageBytes += decodedSize(frame.data);
        images.push({ data: frame.data, mimeType: frame.mimeType });
      }
      if (imageBytes > MAX_IMAGE_BYTES) return error('Extracted frames are too large. Try a shorter video.', 413);

      const audios: Array<{ data: string; mimeType: string }> = [];
      if (payload.audio) {
        if (typeof payload.audio.data !== 'string' || !payload.audio.data) return error('Audio attachment is invalid.', 400);
        if (!safeMime(payload.audio.mimeType, [
          'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
          'audio/mp4', 'audio/m4a', 'audio/aac', 'audio/ogg',
          'audio/opus', 'audio/webm', 'audio/flac',
        ])) return error('This audio type is not supported by the current AI input.', 415);
        if (decodedSize(payload.audio.data) > MAX_AUDIO_BYTES) return error('Audio input is limited to 2 MB per request.', 413);
        audios.push({ data: payload.audio.data, mimeType: payload.audio.mimeType });
      }

      const frameTimes = frames.map((frame, index) => 'Frame ' + (index + 1) + ': ' + frame.timestamp).join('; ');
      const dimensions = payload.mediaWidth && payload.mediaHeight ? payload.mediaWidth + ' x ' + payload.mediaHeight : 'not available';
      const duration = typeof payload.mediaDuration === 'number' ? Math.round(payload.mediaDuration) + ' seconds' : 'not available';
      const mediaNotes = [
        payload.mediaName ? 'Attached media: ' + payload.mediaName : '',
        frames.length ? 'Video keyframes supplied: ' + frameTimes : '',
        frames.length ? 'Video dimensions: ' + dimensions + '; duration: ' + duration + '.' : '',
        payload.audio ? 'A separate audio file was supplied.' : '',
        frames.length ? 'These are sampled still frames, not continuous video. Do not claim to have seen motion, speech or events between sampled frames.' : '',
        !frames.length && !payload.audio ? 'No media was attached. Answer as a normal general-purpose assistant.' : '',
      ].filter(Boolean).join(' | ');

      const system = [
        'You are VDO.ai, a careful multimodal assistant for general chat and media understanding.',
        'Answer naturally and helpfully. Support engineering, education, software, creative work and everyday questions.',
        'Analyse only evidence supplied. Distinguish observed facts, audio evidence, file metadata and reasonable inferences.',
        'Never invent dialogue, identities, objects, events, timestamps, codecs or quality measurements. State when evidence is insufficient.',
        'For sampled video frames, mention the supplied timestamp. A sampled frame does not prove what happened between frames.',
        'For audio, do not claim perfect transcription or certain speaker identity unless supported.',
        'For technical media quality, separate measured metadata from subjective estimates.',
        mediaNotes,
      ].filter(Boolean).join(' ');

      const conversation = history.filter((item) => item.content !== prompt);
      conversation.push({ role: 'user', content: prompt });
      try {
        const result = await ai.generate({
          system,
          messages: conversation,
          ...(images.length ? { images } : {}),
          ...(audios.length ? { audios } : {}),
          maxTokens: 1400,
          thinkingMode: 'FAST',
        });
        return json({
          answer: result.text || 'I could not generate an answer for that request.',
          evidence: { sampledFrames: frames.map((frame) => frame.timestamp), audioAttached: audios.length > 0, sampledFrameMode: frames.length > 0 },
        });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown AI service error';
        return error('The AI service could not complete this request. Please retry. ' + detail.slice(0, 160), 503);
      }
    },
  ],
  'POST /api/media/upload-session': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as MediaBody;
      const originalName = typeof payload.displayName === 'string' ? payload.displayName.slice(0, 180) : 'media-upload';
      const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.toLowerCase() : '';
      const sizeBytes = Number(payload.sizeBytes);
      const allowedMime = [
        'video/mp4', 'video/quicktime', 'video/mpeg', 'video/mpg', 'video/webm',
        'video/x-msvideo', 'video/avi', 'video/x-ms-wmv', 'video/3gpp', 'video/x-flv',
        'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4',
        'audio/aac', 'audio/ogg', 'audio/flac', 'audio/webm', 'audio/opus',
      ];
      if (!safeMime(mimeType, allowedMime)) return error('This media format is not supported by the full-media provider. Use MP4, MOV, WebM, MPEG, AVI, WMV, 3GP, FLV or a supported audio format.', 415);
      if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_MEDIA_UPLOAD_BYTES) return error('Media uploads must be between 1 byte and 1.5 GB.', 413);

      const key = await readGeminiKey();
      if (!key) return error('Full-media AI is not configured yet. The app owner must securely add a Gemini API key.', 503);

      try {
        const quota = await reserveDailyCounter(user!.userId, 'uploads', 3);
        if (!quota) return error('Daily upload limit reached: 3 full-media uploads per account.', 429);
        const sharedQuota = await reserveDailyCounter('vidscope_public_shared', 'uploads', 10);
        if (!sharedQuota) return error('The shared daily upload capacity is currently full. Please try again tomorrow.', 429);

        const forensicsConfig = await readForensicsWorkerConfig();
        const assetId = createAssetId();
        const safeName = originalName.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 90) || 'media';
        const providerDisplayName = 'vdoai-' + assetId.slice(6) + '-' + safeName;
        const sourceStoragePrefix = forensicsConfig ? 'vdoai-media-originals/' + assetId : undefined;
        const createdAt = new Date().toISOString();
        const assetAdd = db.tx.add('media_usage', [{
          id: assetId,
          assetId,
          type: 'media_asset',
          ownerId: user!.userId,
          originalName,
          providerDisplayName,
          mimeType,
          sizeBytes,
          status: 'uploading',
          uploadOffset: 0,
          ...(sourceStoragePrefix ? {
            sourceStoragePrefix,
            sourceStoredOffset: 0,
            sourceChunkCount: 0,
            sourceChunkHashes: [],
          } : {}),
          createdAt,
        }]);
        if (sourceStoragePrefix) {
          const retentionAdd = db.tx.add(FORENSICS_RETENTION_TABLE, [{
            id: assetId,
            type: 'forensics_retention_item',
            assetId,
            ownerId: user!.userId,
            sourceStoragePrefix,
            createdAt,
            expiresAt: new Date(Date.now() + FORENSICS_SOURCE_RETENTION_DAYS * 86400000).toISOString(),
            attempts: 0,
          }]);
          try {
            const [assetIds, retentionIds] = await db.transact([assetAdd, retentionAdd]);
            if (!assetIds[0] || !retentionIds[0]) {
              return error('Could not reserve the media record and its automatic source-retention entry.', 503);
            }
          } catch {
            return error('Could not securely register this upload for automatic source cleanup. Please retry.', 503);
          }
        } else {
          const [stored] = await assetAdd;
          if (!stored) return error('Could not reserve a private media record. Please retry.', 503);
        }

        const response = await fetchTimed(
          'https://generativelanguage.googleapis.com/upload/v1beta/files',
          {
            method: 'POST',
            headers: {
              'x-goog-api-key': key,
              'X-Goog-Upload-Protocol': 'resumable',
              'X-Goog-Upload-Command': 'start',
              'X-Goog-Upload-Header-Content-Length': String(sizeBytes),
              'X-Goog-Upload-Header-Content-Type': mimeType,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ file: { display_name: providerDisplayName } }),
          },
        );
        if (!response.ok) {
          await db.tx.update('media_usage', [{ id: assetId, record: { status: 'failed', updatedAt: new Date().toISOString() }, if: { ownerId: user!.userId } }], { patch: true });
          const detail = (await response.text()).slice(0, 300);
          return error('Gemini upload session failed (' + response.status + '). ' + detail.slice(0, 180), 502);
        }
        const uploadUrl = response.headers.get('x-goog-upload-url') || response.headers.get('X-Goog-Upload-URL');
        if (!uploadUrl || !uploadUrl.startsWith('https://')) {
          await db.tx.update('media_usage', [{ id: assetId, record: { status: 'failed', updatedAt: new Date().toISOString() }, if: { ownerId: user!.userId } }], { patch: true });
          return error('Gemini did not return a secure upload URL.', 502);
        }
        const [sessionStored] = await db.tx.update('media_usage', [{
          id: assetId,
          record: { providerUploadUrl: uploadUrl, uploadOffset: 0, updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, type: 'media_asset', status: 'uploading' },
        }], { patch: true });
        if (!sessionStored) return error('Could not secure the provider upload session. Please retry.', 503);
        // Never return the bearer-like resumable URL to the browser. Upload bytes
        // through the authenticated VDO.ai backend to avoid provider CORS failures.
        return json({ assetId, maxBytes: MAX_MEDIA_UPLOAD_BYTES, chunkBytes: MAX_MEDIA_CHUNK_BYTES, forensicsStagingEnabled: Boolean(sourceStoragePrefix) });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown upload error';
        return error('Could not prepare the media upload. ' + detail.slice(0, 220), 503);
      }
    },
  ],
  'POST /api/media/upload-chunk': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as { assetId?: string; offset?: number; chunkBase64?: string };
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      const offset = Number(payload.offset);
      const encoded = typeof payload.chunkBase64 === 'string' ? payload.chunkBase64 : '';
      if (!isValidAssetId(assetId) || !Number.isSafeInteger(offset) || offset < 0 || !encoded) {
        return error('Invalid upload chunk request.', 400);
      }
      if (encoded.length > Math.ceil(MAX_MEDIA_CHUNK_BYTES / 3) * 4 + 8) {
        return error('This upload chunk is too large. Retry with a smaller chunk.', 413);
      }
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset || asset.status !== 'uploading' || !asset.providerUploadUrl) {
        return error('The upload session is unavailable for this account. Start the upload again.', 404);
      }
      const currentOffset = Number(asset.uploadOffset ?? 0);
      if (offset !== currentOffset) {
        return error('Upload sequence mismatch. The server expects byte offset ' + currentOffset + '.', 409);
      }
      let binary = '';
      try { binary = atob(encoded); } catch { return error('The upload chunk encoding is invalid.', 400); }
      if (!binary.length || binary.length > MAX_MEDIA_CHUNK_BYTES) {
        return error('Upload chunks must be between 1 byte and 3 MiB.', 413);
      }
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const nextOffset = offset + bytes.byteLength;
      if (nextOffset > asset.sizeBytes) return error('The upload chunk exceeds the declared file size.', 413);
      const chunkIndex = Math.floor(offset / MAX_MEDIA_CHUNK_BYTES);
      if (offset !== chunkIndex * MAX_MEDIA_CHUNK_BYTES
        || bytes.byteLength !== expectedChunkLength(asset.sizeBytes, chunkIndex)) {
        return error('Chunk boundaries must match the ordered 3 MiB upload manifest.', 400);
      }
      const finalChunk = nextOffset === asset.sizeBytes;
      const sourcePrefix = typeof asset.sourceStoragePrefix === 'string' ? asset.sourceStoragePrefix : '';
      const stageOriginal = sourcePrefix === 'vdoai-media-originals/' + assetId;
      const existingHashes = Array.isArray(asset.sourceChunkHashes) ? asset.sourceChunkHashes : [];
      if (stageOriginal && existingHashes.length !== chunkIndex) {
        return error('The source-byte manifest is out of sequence. Retry from the last confirmed offset.', 409);
      }
      const chunkSha256 = stageOriginal ? await sha256Hex(bytes) : '';
      let uploadTarget: URL;
      try { uploadTarget = new URL(asset.providerUploadUrl); }
      catch { return error('The stored provider upload session is invalid.', 502); }
      if (uploadTarget.origin !== 'https://generativelanguage.googleapis.com'
        || uploadTarget.pathname !== '/upload/v1beta/files') {
        return error('The stored provider upload session is not an approved Gemini endpoint.', 403);
      }

      try {
        // Preserve the exact source chunk in app-private storage before sending it to Gemini.
        // If Gemini rejects this chunk, the same offset can safely overwrite this deterministic object on retry.
        if (stageOriginal) {
          const sourcePath = forensicsChunkPath(sourcePrefix, chunkIndex);
          const [sourceStored] = await storage.write([{
            path: sourcePath,
            content: encoded,
            contentType: 'application/octet-stream',
          }]);
          if (!sourceStored) return error('VDO.ai could not stage the original source chunk for integrity inspection.', 503);
        }

        const upstream = await fetchTimed(
          asset.providerUploadUrl,
          {
            method: 'POST',
            headers: {
              'X-Goog-Upload-Offset': String(offset),
              'X-Goog-Upload-Command': finalChunk ? 'upload, finalize' : 'upload',
              'Content-Type': asset.mimeType,
            },
            body: new Blob([bytes.buffer as ArrayBuffer], { type: asset.mimeType }),
          },
          120000,
        );
        const accepted = upstream.ok || (!finalChunk && upstream.status === 308);
        if (!accepted) {
          const detail = (await upstream.text().catch(() => '')).slice(0, 180);
          return error('Gemini rejected upload chunk (' + upstream.status + '). ' + detail, 502);
        }

        let providerFileName = '';
        if (finalChunk) {
          const providerResult = await upstream.json() as Record<string, unknown>;
          const providerFile = providerResult.file && typeof providerResult.file === 'object'
            ? providerResult.file as Record<string, unknown>
            : providerResult;
          providerFileName = typeof providerFile.name === 'string' ? providerFile.name : '';
          if (!isValidFileName(providerFileName)) {
            return error('Gemini accepted the final bytes but returned invalid file metadata.', 502);
          }
        }

        const updatedAt = new Date().toISOString();
        const record: Record<string, unknown> = finalChunk
          ? { uploadOffset: nextOffset, providerFileName, providerUploadUrl: undefined, status: 'uploaded', updatedAt }
          : { uploadOffset: nextOffset, updatedAt };
        if (stageOriginal) {
          record.sourceStoredOffset = nextOffset;
          record.sourceChunkCount = chunkIndex + 1;
          record.sourceChunkHashes = [...existingHashes, chunkSha256];
          if (finalChunk) record.sourceUploadCompletedAt = updatedAt;
        }
        const condition: Record<string, unknown> = {
          ownerId: user!.userId, type: 'media_asset', status: 'uploading', uploadOffset: currentOffset,
        };
        if (stageOriginal) condition.sourceStoredOffset = offset;
        const assetUpdate = db.tx.update('media_usage', [{
          id: assetId, record, if: condition,
        }], { patch: true });
        if (stageOriginal) {
          const retentionUpdate = db.tx.update(FORENSICS_RETENTION_TABLE, [{
            id: assetId,
            record: {
              ...(finalChunk ? { sourceUploadCompletedAt: updatedAt } : {}),
              expiresAt: new Date(Date.parse(updatedAt) + FORENSICS_SOURCE_RETENTION_DAYS * 86400000).toISOString(),
            },
            if: { ownerId: user!.userId, assetId, sourceStoragePrefix: sourcePrefix, type: 'forensics_retention_item' },
          }], { patch: true });
          try {
            const [assetResults, retentionResults] = await db.transact([assetUpdate, retentionUpdate]);
            if (!assetResults[0] || !retentionResults[0]) {
              return error('Upload bytes were accepted, but VDO.ai could not commit their retention deadline. Retry the same offset.', 503);
            }
          } catch {
            return error('Upload bytes were accepted, but VDO.ai could not commit their retention deadline. Retry the same offset.', 503);
          }
        } else {
          const [updated] = await assetUpdate;
          if (!updated) {
            return error('The upload state changed while saving progress. Refresh and retry from the last confirmed chunk.', 409);
          }
        }
        return json({
          complete: finalChunk,
          nextOffset,
          forensicsStaged: stageOriginal,
          file: finalChunk ? { name: providerFileName } : null,
        });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown upload error';
        return error('VDO.ai could not complete this upload chunk. Retry the same byte offset. ' + detail.slice(0, 120), 502);
      }
    },
  ],
  'POST /api/media/url-session': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as { url?: string };
      const value = typeof payload.url === 'string' ? payload.url.trim() : '';
      if (value.length > 2048) return error('The YouTube URL is too long.', 413);
      const source = getUrlMedia(value);
      if (!source) return error('Use a valid public YouTube watch, Shorts, Live, embed or youtu.be link. For other video/audio files, upload the file from your device.', 400);
      const assetId = createAssetId();
      const [stored] = await db.tx.add('media_usage', [{
        id: assetId,
        assetId,
        type: 'media_asset',
        ownerId: user!.userId,
        originalName: new URL(source.uri).hostname,
        mimeType: source.mimeType,
        sizeBytes: 0,
        sourceUrl: source.uri,
        status: 'active',
        createdAt: new Date().toISOString(),
      }]);
      if (!stored) return error('Could not create a private media link record. Please retry.', 503);
      return json({ assetId, mimeType: source.mimeType, kind: source.mimeType.startsWith('audio/') ? 'audio' : 'video' });
    },
  ],
  'POST /api/media/file-status': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as MediaBody;
      const fileName = typeof payload.fileName === 'string' ? payload.fileName : '';
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidFileName(fileName) || !isValidAssetId(assetId)) return error('Invalid media file reference.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset || asset.status === 'failed') return error('Media record not found for this account.', 404);
      if (asset.providerFileName && asset.providerFileName !== fileName) return error('This provider file is not linked to the current account upload.', 404);
      const key = await readGeminiKey();
      if (!key) return error('Gemini provider is not configured.', 503);
      try {
        const file = await getGeminiFile(key, fileName);
        if (!file) return error('Uploaded file not found.', 404);
        if (file.displayName !== asset.providerDisplayName || String(file.mimeType || '').toLowerCase() !== asset.mimeType) {
          return error('The uploaded file does not match this account-bound upload session.', 403);
        }
        const providerSize = Number(file.sizeBytes || 0);
        if (providerSize > 0 && providerSize !== asset.sizeBytes) return error('The provider file size does not match the upload request.', 409);
        const state = String(file.state || 'PROCESSING');
        const [updated] = await db.tx.update('media_usage', [{
          id: assetId,
          record: { providerFileName: fileName, status: state.toLowerCase(), updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, type: 'media_asset', status: asset.status },
        }], { patch: true });
        if (!updated) return error('Media ownership or upload state changed. Refresh and retry.', 409);
        return json({
          assetId,
          name: file.name,
          state,
          mimeType: file.mimeType || '',
          displayName: asset.originalName,
          sizeBytes: file.sizeBytes || '',
          videoDuration: (file.videoMetadata as Record<string, unknown> | undefined)?.videoDuration || null,
          error: file.error ? 'Provider reported a media processing error.' : null,
          expirationTime: file.expirationTime || null,
        });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown provider error';
        return error('Could not check media processing status. ' + detail.slice(0, 180), 502);
      }
    },
  ],
  'POST /api/media/forensics/start': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as { assetId?: string };
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidAssetId(assetId)) return error('A valid attached media reference is required.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset) return error('Media record not found for this account.', 404);
      if (asset.sourceUrl || !asset.providerFileName) {
        return error('File-level forensics requires the original file uploaded from this device; public video links are not staged as source bytes.', 409);
      }
      if (asset.status === 'expired' || asset.forensicsStatus === 'expired'
        || (asset.sourceRetentionStatus && !asset.sourceStoragePrefix)) {
        return error('The staged original copy is no longer available (' + (asset.sourceRetentionStatus || 'expired') + '). Re-upload the media to create a new source manifest before starting or retrying FFprobe.', 409);
      }
      const config = await readForensicsWorkerConfig();
      if (!config) return error('The separate media-forensics worker is not configured. Configure MEDIA_WORKER_URL, MEDIA_WORKER_SHARED_SECRET and MEDIA_WORKER_CALLBACK_BASE_URL.', 503);
      const sourcePrefix = asset.sourceStoragePrefix || '';
      const hashes = Array.isArray(asset.sourceChunkHashes) ? asset.sourceChunkHashes : [];
      const expectedChunks = Math.ceil(asset.sizeBytes / MAX_MEDIA_CHUNK_BYTES);
      if (sourcePrefix !== 'vdoai-media-originals/' + assetId
        || Number(asset.uploadOffset) !== asset.sizeBytes
        || Number(asset.sourceStoredOffset) !== asset.sizeBytes
        || Number(asset.sourceChunkCount) !== expectedChunks
        || hashes.length !== expectedChunks
        || hashes.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) {
        return error('The original-byte staging manifest is incomplete. Re-upload this media after worker configuration.', 409);
      }

      if (asset.forensicsJobId) {
        const [existing] = await db.get<ForensicsJobRecord>('media_usage', [asset.forensicsJobId], { consistent: true });
        if (existing && existing.assetId === assetId && existing.ownerId === user!.userId) {
          if (existing.status === 'completed') {
            return json({ jobId: existing.jobId, status: existing.status, reportSummary: existing.reportSummary });
          }
          if (isActiveForensicsStatus(existing.status)) {
            return json({ jobId: existing.jobId, status: existing.status, stage: existing.stage });
          }
        }
      }

      const jobId = 'forensics_' + crypto.randomUUID().replace(/-/g, '');
      const now = new Date().toISOString();
      const jobRecord: ForensicsJobRecord = {
        id: jobId,
        jobId,
        type: 'media_forensics_job',
        assetId,
        ownerId: user!.userId,
        status: 'queued',
        stage: 'queued',
        sourceStoragePrefix: sourcePrefix,
        chunkCount: expectedChunks,
        chunkBytes: MAX_MEDIA_CHUNK_BYTES,
        chunkSha256: hashes,
        totalBytes: asset.sizeBytes,
        mimeType: asset.mimeType,
        originalName: asset.originalName,
        progressBytes: 0,
        createdAt: now,
        updatedAt: now,
        chainOfCustodyEvents: [
          { event: 'original_uploaded_through_authenticated_backend', at: asset.sourceUploadCompletedAt || now,
            assetId, fileSizeBytes: asset.sizeBytes, chunkCount: expectedChunks },
          { event: 'forensics_job_requested', at: now, actor: 'authenticated_account_user' },
        ],
      };
      const previousJobId = asset.forensicsJobId;
      try {
        const addJob = db.tx.add('media_usage', [jobRecord as unknown as Record<string, unknown>]);
        const linkJob = db.tx.update('media_usage', [{
          id: assetId,
          record: {
            forensicsJobId: jobId,
            forensicsStatus: 'queued',
            forensicsReportPath: undefined,
            forensicsReportSha256: undefined,
            forensicsSummary: undefined,
            forensicsEvidence: undefined,
            updatedAt: now,
          },
          if: {
            ownerId: user!.userId,
            type: 'media_asset',
            status: 'uploaded',
            uploadOffset: asset.sizeBytes,
            sourceStoredOffset: asset.sizeBytes,
            forensicsJobId: previousJobId,
          },
        }], { patch: true });
        const extendSourceRetention = db.tx.update(FORENSICS_RETENTION_TABLE, [{
          id: assetId,
          record: { expiresAt: new Date(Date.now() + FORENSICS_SOURCE_RETENTION_DAYS * 86400000).toISOString() },
          if: { ownerId: user!.userId, assetId, sourceStoragePrefix: sourcePrefix, type: 'forensics_retention_item' },
        }], { patch: true });
        const [jobAdded, assetLinked, sourceDeadlineExtended] = await db.transact([addJob, linkJob, extendSourceRetention]);
        if (!jobAdded[0] || !assetLinked[0] || !sourceDeadlineExtended[0]) {
          return error('The source-retention record changed before the scan could be safely queued. Re-upload the media if its staged original has expired.', 409);
        }
      } catch {
        return error('Could not create a unique forensics job for this asset. Refresh and retry.', 409);
      }

      const callbackBase = config.callbackBaseUrl;
      const requestBody = {
        job_id: jobId,
        asset_id: assetId,
        total_bytes: asset.sizeBytes,
        chunk_bytes: MAX_MEDIA_CHUNK_BYTES,
        chunk_count: expectedChunks,
        chunk_sha256: hashes,
        source_gateway_url: callbackBase + '/api/internal/forensics/source-chunk',
        result_callback_url: callbackBase + '/api/internal/forensics/result',
        original_name: asset.originalName.slice(0, 180),
        mime_type: asset.mimeType,
      };
      try {
        const response = await fetchTimed(config.workerUrl + '/v1/jobs', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + config.sharedSecret,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
        }, 60000);
        if (!response.ok) {
          if (response.status === 429) {
            throw new Error('worker_queue_full');
          }
          const detail = (await response.text().catch(() => '')).slice(0, 200);
          throw new Error('Worker rejected the job (' + response.status + '). ' + detail);
        }
        const accepted = await response.json() as Record<string, unknown>;
        if (accepted.job_id !== jobId) throw new Error('The worker returned a mismatched job ID.');
        return json({ jobId, status: 'queued', stage: 'queued' }, 202);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Worker dispatch failed.';
        const queueFull = detail === 'worker_queue_full';
        await db.tx.update('media_usage', [{
          id: jobId,
          record: { status: 'failed', stage: 'failed', errorCode: queueFull ? 'worker_queue_full' : 'worker_dispatch_failed', updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, assetId },
        }], { patch: true });
        await db.tx.update('media_usage', [{
          id: assetId,
          record: { forensicsStatus: 'failed', updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, forensicsJobId: jobId },
        }], { patch: true });
        if (queueFull) {
          return error('The media-forensics queue is busy. Please retry shortly.', 429);
        }
        return error('The FFprobe worker could not accept this job. ' + detail.slice(0, 240), 503);
      }
    },
  ],
  'POST /api/media/forensics/cancel': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as { assetId?: string };
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidAssetId(assetId)) return error('Invalid media reference.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset) return error('Media record not found for this account.', 404);
      if (!asset.forensicsJobId) return error('No forensic scan exists for this media.', 404);
      const [job] = await db.get<ForensicsJobRecord>('media_usage', [asset.forensicsJobId], { consistent: true });
      if (!job || job.assetId !== assetId || job.ownerId !== user!.userId) {
        return error('Forensics job not found for this account.', 404);
      }
      if (!isActiveForensicsStatus(job.status)) {
        return json({ jobId: job.jobId, status: job.status, cancelled: job.status === 'cancelled' });
      }
      const config = await readForensicsWorkerConfig();
      if (!config) return error('The media-forensics worker is not configured.', 503);

      const requestedAt = job.cancelRequestedAt || new Date().toISOString();
      const [marked] = await db.tx.update('media_usage', [{
        id: job.jobId,
        record: {
          status: 'cancel_requested',
          stage: 'cancel_requested',
          cancelRequestedAt: requestedAt,
          chainOfCustodyEvents: [
            ...(job.chainOfCustodyEvents || []),
            { event: 'forensics_cancellation_requested', at: requestedAt, actor: 'authenticated_account_user' },
          ],
          updatedAt: new Date().toISOString(),
        },
        if: { ownerId: user!.userId, assetId, status: job.status },
      }], { patch: true });
      if (!marked) return error('The scan state changed. Refresh and retry cancellation.', 409);
      const [assetMarked] = await db.tx.update('media_usage', [{
        id: assetId,
        record: { forensicsStatus: 'cancel_requested', updatedAt: new Date().toISOString() },
        if: { ownerId: user!.userId, forensicsJobId: job.jobId, type: 'media_asset' },
      }], { patch: true });
      if (!assetMarked) return error('The media state changed while cancellation was requested. Refresh the scan status.', 409);

      try {
        const response = await fetchTimed(config.workerUrl + '/v1/jobs/' + encodeURIComponent(job.jobId), {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + config.sharedSecret },
        }, 15000);
        if (!response.ok) {
          return error('Cancellation was recorded, but the worker has not confirmed it yet. The status check will retry the stop request.', 503);
        }
        const remote = await response.json() as Record<string, unknown>;
        const remoteStatus = typeof remote.status === 'string' ? remote.status : 'cancel_requested';
        const finalStatus = ['cancelled', 'completed', 'failed', 'expired'].includes(remoteStatus)
          ? remoteStatus : 'cancel_requested';
        await db.tx.update('media_usage', [{
          id: job.jobId,
          record: { status: finalStatus, stage: finalStatus, updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, assetId, cancelRequestedAt: requestedAt },
        }], { patch: true });
        await db.tx.update('media_usage', [{
          id: assetId,
          record: { forensicsStatus: finalStatus, updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, forensicsJobId: job.jobId, type: 'media_asset' },
        }], { patch: true });
        return json({
          jobId: job.jobId,
          status: finalStatus,
          cancelled: finalStatus === 'cancelled',
          mediaDeleted: false,
        });
      } catch {
        return error('Cancellation is recorded, but the worker could not be reached. Refresh the scan status to retry.', 503);
      }
    },
  ],
  'POST /api/media/forensics/status': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as { assetId?: string };
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidAssetId(assetId)) return error('Invalid media reference.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset) return error('Media record not found for this account.', 404);
      if (!asset.forensicsJobId) return json({ status: 'not_started' });
      const [job] = await db.get<ForensicsJobRecord>('media_usage', [asset.forensicsJobId], { consistent: true });
      if (!job || job.assetId !== assetId || job.ownerId !== user!.userId) return error('Forensics job not found for this account.', 404);

      let status = job.status;
      let stage = job.stage;
      let progressBytes = Number(job.progressBytes || 0);
      const config = await readForensicsWorkerConfig();
      if (config && isActiveForensicsStatus(status)) {
        try {
          const response = await fetchTimed(config.workerUrl + '/v1/jobs/' + encodeURIComponent(job.jobId), {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + config.sharedSecret },
          }, 15000);
          if (response.ok) {
            const remote = await response.json() as Record<string, unknown>;
            let remoteStatus = typeof remote.status === 'string' ? remote.status : status;
            let remoteStage = typeof remote.stage === 'string' ? remote.stage : stage;
            let remoteProgress = Number(remote.progress_bytes);
            if (job.cancelRequestedAt && !['cancelled', 'completed', 'failed', 'expired'].includes(remoteStatus)) {
              // Keep retrying the stop request if a prior network failure prevented
              // the worker from receiving cancellation.
              const stop = await fetchTimed(config.workerUrl + '/v1/jobs/' + encodeURIComponent(job.jobId), {
                method: 'DELETE',
                headers: { Authorization: 'Bearer ' + config.sharedSecret },
              }, 12000);
              if (stop.ok) {
                const stopped = await stop.json() as Record<string, unknown>;
                remoteStatus = typeof stopped.status === 'string' ? stopped.status : 'cancel_requested';
                remoteStage = remoteStatus;
              }
            }
            if (remoteStatus === 'callback_failed' && !job.cancelRequestedAt) {
              // Retry the already-created report from the worker's persistent disk;
              // do not re-download or re-run FFprobe just because callback delivery failed.
              const retry = await fetchTimed(
                config.workerUrl + '/v1/jobs/' + encodeURIComponent(job.jobId) + '/retry-callback',
                {
                  method: 'POST',
                  headers: { Authorization: 'Bearer ' + config.sharedSecret },
                },
                25000,
              );
              if (retry.ok) {
                const retried = await retry.json() as Record<string, unknown>;
                if (retried.status === 'completed') {
                  remoteStatus = 'completed';
                  remoteStage = 'completed';
                  remoteProgress = job.totalBytes;
                } else if (retried.status === 'failed') {
                  remoteStatus = 'failed';
                  remoteStage = 'failed';
                }
              }
            }
            status = remoteStatus;
            stage = remoteStage;
            if (Number.isFinite(remoteProgress)) progressBytes = Math.max(0, Math.min(job.totalBytes, remoteProgress));
            await db.tx.update('media_usage', [{
              id: job.jobId,
              record: {
                status,
                stage,
                progressBytes,
                errorCode: status === 'completed' ? undefined : typeof remote.error_code === 'string' ? remote.error_code : job.errorCode,
                updatedAt: new Date().toISOString(),
              },
              if: { ownerId: user!.userId, assetId },
            }], { patch: true });
          }
        } catch {
          // Preserve the last persisted status if the worker is temporarily unreachable.
        }
      }

      // The worker callback may have updated the report after the initial read above.
      // Re-read after remote polling so the first completed response includes the committed report path and summary.
      const [latestJob] = await db.get<ForensicsJobRecord>('media_usage', [job.jobId], { consistent: true });
      const [latestAsset] = await db.get<MediaAssetRecord>('media_usage', [assetId], { consistent: true });
      if (!latestJob || latestJob.ownerId !== user!.userId || latestJob.assetId !== assetId
        || !latestAsset || latestAsset.ownerId !== user!.userId || latestAsset.status === 'deleted') {
        return error('The forensic result is not available for this account.', 404);
      }

      let sourceCleanupStatus = latestJob.sourceCleanupStatus || 'pending';
      if (latestJob.status === 'completed' && sourceCleanupStatus === 'pending'
        && latestJob.sourceStoragePrefix && latestJob.chunkCount > 0) {
        try {
          const sourcePaths = Array.from(
            { length: latestJob.chunkCount },
            (_, index) => forensicsChunkPath(latestJob.sourceStoragePrefix || '', index),
          );
          const deleted = await storage.delete(sourcePaths);
          const cleanupConfirmed = deleted.length === sourcePaths.length && deleted.every(Boolean);
          if (cleanupConfirmed) {
            const cleanedAt = new Date().toISOString();
            const cleanJob = db.tx.update('media_usage', [{
              id: latestJob.jobId,
              record: {
                sourceStoragePrefix: undefined,
                chunkSha256: undefined,
                sourceCleanupStatus: 'completed',
                updatedAt: cleanedAt,
              },
              if: { ownerId: user!.userId, assetId, status: 'completed' },
            }], { patch: true });
            const cleanAsset = db.tx.update('media_usage', [{
              id: assetId,
              record: {
                sourceStoragePrefix: undefined,
                sourceStoredOffset: undefined,
                sourceChunkCount: undefined,
                sourceChunkHashes: undefined,
                updatedAt: cleanedAt,
              },
              if: { ownerId: user!.userId, forensicsJobId: latestJob.jobId, forensicsStatus: 'completed' },
            }], { patch: true });
            await db.transact([cleanJob, cleanAsset]);
            await db.delete(FORENSICS_RETENTION_TABLE, [assetId]).catch(() => []);
            sourceCleanupStatus = 'completed';
          }
        } catch {
          sourceCleanupStatus = 'pending';
        }
      }

      let reportUrl: string | undefined;
      if (latestJob.reportPath && latestJob.status === 'completed') {
        const [signed] = await storage.url([latestJob.reportPath]);
        reportUrl = typeof signed?.url === 'string' ? signed.url : undefined;
      }
      return json({
        jobId: latestJob.jobId,
        status: latestJob.status === 'completed' ? 'completed' : status,
        stage: latestJob.status === 'completed' ? 'completed' : stage,
        progressBytes: latestJob.status === 'completed' ? latestJob.totalBytes : progressBytes,
        totalBytes: latestJob.totalBytes,
        progressPercent: Math.round(((latestJob.status === 'completed' ? latestJob.totalBytes : progressBytes) / Math.max(1, latestJob.totalBytes)) * 100),
        errorCode: latestJob.errorCode,
        reportSummary: latestJob.reportSummary || latestAsset.forensicsSummary || null,
        reportUrl: reportUrl || null,
        sourceCleanupStatus,
      });
    },
  ],
  'GET /api/internal/forensics/source-chunk': [
    async ({ query, event }) => {
      const secret = await readForensicsWorkerSecret();
      if (!secret || !workerAuthorized(event, secret)) return error('Unauthorized worker request.', 401);
      const jobId = typeof query.jobId === 'string' ? query.jobId : '';
      const chunkIndex = Number(query.chunkIndex);
      if (!/^forensics_[a-f0-9]{32}$/.test(jobId) || !Number.isSafeInteger(chunkIndex) || chunkIndex < 0) {
        return error('Invalid source chunk request.', 400);
      }
      const [job] = await db.get<ForensicsJobRecord>('media_usage', [jobId], { consistent: true });
      if (!job || job.type !== 'media_forensics_job' || !isActiveForensicsStatus(job.status)
        || job.cancelRequestedAt || job.status === 'cancel_requested'
        || chunkIndex >= job.chunkCount || !job.sourceStoragePrefix) {
        return error('Source chunk is not available for this job.', 404);
      }
      const [asset] = await db.get<MediaAssetRecord>('media_usage', [job.assetId], { consistent: true });
      if (!asset || asset.ownerId !== job.ownerId || asset.status === 'deleted' || asset.forensicsJobId !== jobId) {
        return error('Source asset is no longer available.', 404);
      }
      const path = forensicsChunkPath(job.sourceStoragePrefix, chunkIndex);
      const [signed] = await storage.url([path]);
      if (!signed?.url) return error('Could not create a temporary source download link.', 503);
      return json({
        chunkIndex,
        sizeBytes: expectedChunkLength(job.totalBytes, chunkIndex),
        sha256: job.chunkSha256[chunkIndex],
        downloadUrl: signed.url,
      });
    },
  ],
  'POST /api/internal/forensics/result': [
    async ({ body, event }) => {
      const secret = await readForensicsWorkerSecret();
      if (!secret || !workerAuthorized(event, secret)) return error('Unauthorized worker request.', 401);
      const payload = (body ?? {}) as ForensicsResultBody;
      const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';
      if (!/^forensics_[a-f0-9]{32}$/.test(jobId)) return error('Invalid worker job reference.', 400);
      const [job] = await db.get<ForensicsJobRecord>('media_usage', [jobId], { consistent: true });
      if (!job || job.type !== 'media_forensics_job') return error('Forensics job not found.', 404);
      const [asset] = await db.get<MediaAssetRecord>('media_usage', [job.assetId], { consistent: true });
      if (!asset || asset.ownerId !== job.ownerId || asset.status === 'deleted' || asset.forensicsJobId !== jobId) {
        return error('The source asset is no longer available.', 404);
      }
      if (job.status === 'completed' && asset.forensicsStatus === 'completed') {
        const previousSourceSha = typeof job.reportSummary?.sha256 === 'string' ? job.reportSummary.sha256 : '';
        if (payload.status === 'completed' && payload.sourceSha256 === previousSourceSha) {
          return json({ stored: true, status: 'completed', reportSha256: job.reportSha256, duplicate: true });
        }
        return error('This job already has a completed report with a different result.', 409);
      }
      if (job.status === 'failed' && payload.status === 'failed') {
        return json({ stored: true, status: 'failed', duplicate: true });
      }
      if (job.cancelRequestedAt || job.status === 'cancel_requested') {
        return error('This forensic job is being cancelled; its result callback is no longer accepted.', 409);
      }
      if (!isActiveForensicsStatus(job.status)) {
        return error('This forensic job is no longer active; its source-retention window may have expired.', 409);
      }
      if (payload.status === 'failed') {
        const errorCode = typeof payload.errorCode === 'string' && /^[a-z0-9_]{1,80}$/.test(payload.errorCode)
          ? payload.errorCode : 'media_inspection_failed';
        const failedAt = new Date().toISOString();
        await db.tx.update('media_usage', [{
          id: jobId,
          record: {
            status: 'failed', stage: 'failed', errorCode, updatedAt: failedAt,
            chainOfCustodyEvents: [...(job.chainOfCustodyEvents || []), { event: 'worker_reported_failure', at: failedAt, errorCode }],
          },
          if: { ownerId: job.ownerId, assetId: job.assetId },
        }], { patch: true });
        await db.tx.update('media_usage', [{
          id: job.assetId,
          record: { forensicsStatus: 'failed', updatedAt: failedAt },
          if: { ownerId: job.ownerId, forensicsJobId: jobId },
        }], { patch: true });
        return json({ stored: true, status: 'failed' });
      }
      if (payload.status !== 'completed' || !payload.report || typeof payload.report !== 'object') {
        return error('The worker returned an unsupported result payload.', 400);
      }
      const report = payload.report;
      const input = report.input && typeof report.input === 'object' ? report.input as Record<string, unknown> : {};
      const integrity = report.integrity_check && typeof report.integrity_check === 'object'
        ? report.integrity_check as Record<string, unknown> : {};
      const acquisition = report.acquisition && typeof report.acquisition === 'object'
        ? report.acquisition as Record<string, unknown> : {};
      const reportSha = typeof input.sha256 === 'string' ? input.sha256 : '';
      if (!/^[a-f0-9]{64}$/.test(reportSha)
        || reportSha !== payload.sourceSha256
        || Number(input.size_bytes) !== job.totalBytes
        || Number(payload.sourceBytes) !== job.totalBytes
        || Number(payload.verifiedChunkCount) !== job.chunkCount
        || acquisition.all_chunk_hashes_verified !== true
        || Number(acquisition.verified_chunk_count) !== job.chunkCount
        || integrity.stable_during_inspection !== true) {
        return error('The worker result did not pass source hash, size and stability validation.', 409);
      }
      const serialized = JSON.stringify(report);
      const reportBytes = new TextEncoder().encode(serialized).byteLength;
      if (reportBytes > 4 * 1024 * 1024) return error('The forensic report exceeds the configured report-size limit.', 413);
      const reportPath = 'vdoai-media-forensics-reports/' + job.assetId + '/' + job.jobId + '.json';
      const [saved] = await storage.write([{
        path: reportPath,
        content: serialized,
        contentType: 'application/json',
      }]);
      if (!saved) return error('VDO.ai could not securely store the FFprobe report.', 503);
      const reportSha256 = await sha256Hex(new TextEncoder().encode(serialized));
      const summaryData = report.summary && typeof report.summary === 'object'
        ? report.summary as Record<string, unknown> : {};
      const tool = report.tool && typeof report.tool === 'object'
        ? report.tool as Record<string, unknown> : {};
      const counts = summaryData.stream_counts && typeof summaryData.stream_counts === 'object'
        ? summaryData.stream_counts as Record<string, unknown> : {};
      const completedAt = new Date().toISOString();
      const events = [
        ...(job.chainOfCustodyEvents || []),
        { event: 'worker_acquired_and_verified_source', at: typeof acquisition.downloaded_at === 'string' ? acquisition.downloaded_at : completedAt, sourceSha256: reportSha },
        { event: 'ffprobe_report_validated_and_stored', at: completedAt, reportSha256, reportBytes },
      ];
      const summary: Record<string, unknown> = {
        sizeBytes: job.totalBytes,
        sha256: reportSha,
        containerFormat: typeof summaryData.container_format_names === 'string' ? summaryData.container_format_names : null,
        durationSeconds: summaryData.duration_seconds ?? null,
        streamCounts: counts,
        chapterCount: Array.isArray(report.chapters) ? report.chapters.length : 0,
        programCount: Array.isArray(report.programs) ? report.programs.length : 0,
        ffprobeVersion: typeof tool.version === 'string' ? tool.version : 'unknown',
        reportSha256,
        reportBytes,
        inspectionStable: true,
        verifiedChunkCount: job.chunkCount,
        completedAt,
      };
      const jobPatch: Record<string, unknown> = {
        status: 'completed',
        stage: 'completed',
        progressBytes: job.totalBytes,
        reportPath,
        reportSha256,
        reportBytes,
        reportSummary: summary,
        chainOfCustodyEvents: events,
        sourceCleanupStatus: 'pending',
        updatedAt: completedAt,
      };
      const assetPatch: Record<string, unknown> = {
        forensicsStatus: 'completed',
        forensicsReportPath: reportPath,
        forensicsReportSha256: reportSha256,
        forensicsSummary: summary,
        forensicsEvidence: {
          container_stream_inventory: Array.isArray(report.streams),
          sha256_manifest: true,
          chain_of_custody_record: events.length >= 4,
        },
        updatedAt: completedAt,
      };
      try {
        const updateJob = db.tx.update('media_usage', [{
          id: jobId,
          record: jobPatch,
          if: { ownerId: job.ownerId, assetId: job.assetId },
        }], { patch: true });
        const updateAsset = db.tx.update('media_usage', [{
          id: job.assetId,
          record: assetPatch,
          if: { ownerId: job.ownerId, forensicsJobId: jobId },
        }], { patch: true });
        await db.transact([updateJob, updateAsset]);
      } catch {
        return error('The validated report was stored but its job and asset records could not be committed together.', 503);
      }

      // Keep source chunks until the verified report is indexed on both owner-scoped records.
      const paths = Array.from({ length: job.chunkCount }, (_, index) => forensicsChunkPath(job.sourceStoragePrefix || '', index));
      let cleanupOk = false;
      try {
        const deleted = await storage.delete(paths);
        cleanupOk = deleted.length === paths.length && deleted.every(Boolean);
      } catch {
        cleanupOk = false;
      }
      if (cleanupOk) {
        const cleanedAt = new Date().toISOString();
        const cleanJob = db.tx.update('media_usage', [{
          id: jobId,
          record: {
            sourceStoragePrefix: undefined,
            chunkSha256: undefined,
            sourceCleanupStatus: 'completed',
            updatedAt: cleanedAt,
          },
          if: { ownerId: job.ownerId, assetId: job.assetId, status: 'completed' },
        }], { patch: true });
        const cleanAsset = db.tx.update('media_usage', [{
          id: job.assetId,
          record: {
            sourceStoragePrefix: undefined,
            sourceStoredOffset: undefined,
            sourceChunkCount: undefined,
            sourceChunkHashes: undefined,
            updatedAt: cleanedAt,
          },
          if: { ownerId: job.ownerId, forensicsJobId: jobId, forensicsStatus: 'completed' },
        }], { patch: true });
        try {
          await db.transact([cleanJob, cleanAsset]);
          await db.delete(FORENSICS_RETENTION_TABLE, [job.assetId]).catch(() => []);
        } catch {
          // The scheduled retention sweeper will retry storage cleanup and remove this queue entry.
        }
      }
      return json({
        stored: true,
        status: 'completed',
        reportSha256,
        sourceCleanupStatus: cleanupOk ? 'completed' : 'pending',
      });
    },
  ],
  'POST /api/media/interactions': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as MediaBody;
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidAssetId(assetId)) return error('A valid attached media reference is required.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset) return error('Media record not found for this account.', 404);
      if (!asset.providerFileName && !asset.sourceUrl) return error('The media upload is not ready yet. Check its processing status and retry.', 409);
      if (payload.previousInteractionId && payload.previousInteractionId !== asset.lastInteractionId) {
        return error('This follow-up does not belong to the attached media conversation.', 404);
      }

      const key = await readGeminiKey();
      if (!key) return error('Gemini provider is not configured.', 503);
      try {
        const result = await createGeminiInteraction(key, payload, user!.userId, asset);
        if (!result.id) return json({ status: result.status, fileState: result.fileState, sourceLabel: result.sourceLabel }, 202);
        const [updated] = await db.tx.update('media_usage', [{
          id: assetId,
          record: { lastInteractionId: result.id, updatedAt: new Date().toISOString() },
          if: { ownerId: user!.userId, type: 'media_asset', status: asset.status, lastInteractionId: asset.lastInteractionId },
        }], { patch: true });
        if (!updated) return error('Media access or conversation state changed while analysis was starting. Reattach the file and retry.', 409);
        return json({
          interactionId: result.id,
          status: result.status,
          sourceLabel: result.sourceLabel,
          answer: result.answer,
        }, 202);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown analysis error';
        return error(detail.slice(0, 700), /Daily AI analysis limit|shared daily AI capacity/.test(detail) ? 429 : 502);
      }
    },
  ],
  'POST /api/media/interaction-status': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as MediaBody;
      const interactionId = typeof payload.interactionId === 'string' ? payload.interactionId : '';
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidInteractionId(interactionId) || !isValidAssetId(assetId)) return error('Invalid analysis reference.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset || asset.lastInteractionId !== interactionId) return error('Analysis reference not found for this account.', 404);
      const key = await readGeminiKey();
      if (!key) return error('Gemini provider is not configured.', 503);
      try {
        const response = await fetchTimed(
          'https://generativelanguage.googleapis.com/v1beta/interactions/' + encodeURIComponent(interactionId),
          {
            method: 'GET',
            headers: { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
          },
        );
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 300);
          return error('Could not retrieve analysis status (' + response.status + '). ' + detail.slice(0, 180), 502);
        }
        const result = await response.json() as Record<string, unknown>;
        const status = typeof result.status === 'string' ? result.status : 'unknown';
        return json({
          interactionId,
          status,
          answer: extractInteractionText(result),
          error: status === 'failed' ? 'The provider could not complete this analysis.' : null,
        });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown status error';
        return error('Could not retrieve analysis status. ' + detail.slice(0, 180), 502);
      }
    },
  ],
  'POST /api/media/delete': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as MediaBody;
      const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
      if (!isValidAssetId(assetId)) return error('Invalid media reference.', 400);
      const asset = await getOwnedAsset(assetId, user!.userId);
      if (!asset) return error('Media record not found for this account.', 404);
      const key = await readGeminiKey();
      if (!key) return error('Gemini provider is not configured.', 503);
      try {
        if (asset.providerFileName) {
          const response = await fetchTimed(
            'https://generativelanguage.googleapis.com/v1beta/' + asset.providerFileName,
            { method: 'DELETE', headers: { 'x-goog-api-key': key } },
          );
          if (!response.ok && response.status !== 404) return error('Provider did not confirm media deletion.', 502);
        }
        const workerConfig = await readForensicsWorkerConfig();
        if (asset.forensicsJobId && workerConfig) {
          await fetchTimed(workerConfig.workerUrl + '/v1/jobs/' + encodeURIComponent(asset.forensicsJobId), {
            method: 'DELETE',
            headers: { Authorization: 'Bearer ' + workerConfig.sharedSecret },
          }).catch(() => null);
        }
        const sourcePrefix = asset.sourceStoragePrefix;
        if (sourcePrefix) {
          const listed = await storage.list({ prefix: sourcePrefix + '/', limit: 1000 });
          if (listed.paths.length) {
            const deleted = await storage.delete(listed.paths);
            if (deleted.some(value => !value)) return error('Provider media was deleted, but VDO.ai could not confirm removal of every staged source chunk. Retry media deletion.', 502);
          }
        }
        if (asset.forensicsReportPath) {
          const [reportDeleted] = await storage.delete([asset.forensicsReportPath]);
          if (!reportDeleted) return error('Provider media was deleted, but VDO.ai could not confirm report deletion. Retry media deletion.', 502);
        }
        await db.delete(FORENSICS_RETENTION_TABLE, [assetId]).catch(() => []);
        if (asset.forensicsJobId) {
          await db.tx.update('media_usage', [{
            id: asset.forensicsJobId,
            record: { status: 'cancelled', stage: 'cancelled', updatedAt: new Date().toISOString() },
            if: { ownerId: user!.userId, assetId },
          }], { patch: true });
        }
        const [updated] = await db.tx.update('media_usage', [{
          id: assetId,
          record: {
            status: 'deleted',
            providerFileName: undefined,
            sourceUrl: undefined,
            lastInteractionId: undefined,
            sourceStoragePrefix: undefined,
            sourceChunkHashes: undefined,
            sourceChunkCount: undefined,
            sourceStoredOffset: undefined,
            forensicsReportPath: undefined,
            forensicsReportSha256: undefined,
            forensicsSummary: undefined,
            forensicsEvidence: undefined,
            deletedAt: new Date().toISOString(),
          },
          if: { ownerId: user!.userId, type: 'media_asset' },
        }], { patch: true });
        if (!updated) return error('Media deletion could not be recorded. Refresh and retry.', 409);
        return json({ deleted: true });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown media cleanup error';
        return error('Could not complete media cleanup. ' + detail.slice(0, 180), 502);
      }
    },
  ]
});
