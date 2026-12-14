import {buildPerspectivePlan,type PerspectiveFocus} from './perspective-planner.mjs';
import {
  ai,
  db,
  error,
  increment,
  json,
  requireAuth,
  router,
  secrets,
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
  createdAt: string;
  updatedAt?: string;
};

const MAX_PROMPT_LENGTH = 6000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 1536 * 1024 * 1024;
const MAX_MEDIA_CHUNK_BYTES = 3 * 1024 * 1024;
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
  let sourceLabel = '';

  if (payload.previousInteractionId) {
    if (!isValidInteractionId(payload.previousInteractionId) || payload.previousInteractionId !== asset.lastInteractionId) {
      throw new Error('This follow-up does not belong to the attached media conversation.');
    }
    input.push({
      type: 'text',
      text: 'Continue the same media conversation using the previously supplied video/audio context. Cite timestamps when the evidence supports them, distinguish observation from inference, and state uncertainty instead of inventing details. Do not claim file-level forensic checks that this application has not run. User request: ' + prompt,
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
      text: 'Analyse the complete supplied ' + mediaType + ' asset. Use timestamps where possible. For broad review requests, organize the answer as: (1) concise overview, (2) chronological scene or event timeline, (3) observed visual content and actions, (4) on-screen text when legible, (5) spoken content and approximate speaker turns when audible, (6) non-speech sounds, (7) links between audio and visual events, and (8) uncertainties and blind spots. Separate direct observations from inferences. Never invent details or overstate transcript accuracy. Do not claim raw container/codec inspection, cryptographic hash verification, C2PA signature validation, embedded attachment extraction, steganography scanning, encryption/DRM detection or decryption; those tools are not yet integrated. User request: ' + prompt,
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
      text: 'Analyse the complete supplied media. Use timestamps where possible, distinguish observed/audible evidence from inference, and never invent details. User request: ' + prompt,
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
        return json({ geminiConfigured: names.includes('GEMINI_API_KEY') });
      } catch {
        return json({ geminiConfigured: false });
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

        const assetId = createAssetId();
        const safeName = originalName.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 90) || 'media';
        const providerDisplayName = 'vdoai-' + assetId.slice(6) + '-' + safeName;
        const [stored] = await db.tx.add('media_usage', [{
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
          createdAt: new Date().toISOString(),
        }]);
        if (!stored) return error('Could not reserve a private media record. Please retry.', 503);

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
        return json({ assetId, maxBytes: MAX_MEDIA_UPLOAD_BYTES, chunkBytes: MAX_MEDIA_CHUNK_BYTES });
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : 'Unknown upload error';
        return error('Could not prepare the media upload. ' + detail.slice(0, 220), 503);
      }
    },
  ],
  'POST /api/media/upload-chunk': [
    requireAuth(),
    async ({ body, user }) => {
      const payload = (body ?? {}) as {
        assetId?: string;
        offset?: number;
        chunkBase64?: string;
      };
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
      try {
        binary = atob(encoded);
      } catch {
        return error('The upload chunk encoding is invalid.', 400);
      }
      if (!binary.length || binary.length > MAX_MEDIA_CHUNK_BYTES) {
        return error('Upload chunks must be between 1 byte and 3 MiB.', 413);
      }
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      const nextOffset = offset + bytes.byteLength;
      if (nextOffset > asset.sizeBytes) return error('The upload chunk exceeds the declared file size.', 413);
      const finalChunk = nextOffset === asset.sizeBytes;
      let uploadTarget: URL;
      try {
        uploadTarget = new URL(asset.providerUploadUrl);
      } catch {
        return error('The stored provider upload session is invalid.', 502);
      }
      if (uploadTarget.origin !== 'https://generativelanguage.googleapis.com'
        || uploadTarget.pathname !== '/upload/v1beta/files') {
        return error('The stored provider upload session is not an approved Gemini endpoint.', 403);
      }

      try {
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
          // Do not echo the upload URL or session query string in an error message.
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

        const record = finalChunk
          ? {
              uploadOffset: nextOffset,
              providerFileName,
              providerUploadUrl: undefined,
              status: 'uploaded',
              updatedAt: new Date().toISOString(),
            }
          : { uploadOffset: nextOffset, updatedAt: new Date().toISOString() };
        const [updated] = await db.tx.update('media_usage', [{
          id: assetId,
          record,
          if: {
            ownerId: user!.userId,
            type: 'media_asset',
            status: 'uploading',
            uploadOffset: currentOffset,
          },
        }], { patch: true });
        if (!updated) {
          return error('The upload state changed while saving progress. Refresh and retry from the last confirmed chunk.', 409);
        }
        return json({
          complete: finalChunk,
          nextOffset,
          file: finalChunk ? { name: providerFileName } : null,
        });
      } catch {
        return error('VDO.ai could not reach Gemini for this chunk. Retry the same chunk; confirmed upload progress has not been advanced.', 502);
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
        const [updated] = await db.tx.update('media_usage', [{
          id: assetId,
          record: {
            status: 'deleted',
            providerFileName: undefined,
            sourceUrl: undefined,
            lastInteractionId: undefined,
            deletedAt: new Date().toISOString(),
          },
          if: { ownerId: user!.userId, type: 'media_asset' },
        }], { patch: true });
        if (!updated) return error('Media deletion could not be recorded. Refresh and retry.', 409);
        return json({ deleted: true });
      } catch {
        return error('Could not delete the provider media file.', 502);
      }
    },
  ],
});
