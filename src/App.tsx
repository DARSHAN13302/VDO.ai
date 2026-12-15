import { useEffect, useRef, useState } from 'react';
import {
    Activity, ArrowRight, AudioLines, CircleHelp, Clock3,
    FileAudio, FileVideo, Film, Headphones, Menu, MessageCircle,
    Paperclip, Plus, Search, Send, ShieldCheck, Sparkles,
    UploadCloud, UserRound, X, Download, Link2, LogOut, LoaderCircle,
    Trash2, LockKeyhole
} from 'lucide-react';
import { api, auth } from '@appdeploy/client';
import { createVideoFrames, readAudioFile, formatBytes } from './lib/media';

type ChatMessage = {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    time: string;
    mediaNote?: string;
};
type Frame = { timestamp: string; data: string; mimeType: string };
type MediaAsset = {
    name: string;
    kind: 'video' | 'audio';
    mimeType: string;
    sizeBytes: number;
    assetId?: string;
    fileName?: string;
    sourceUrl?: string;
    duration?: number;
    width?: number;
    height?: number;
    forensicsStagingEnabled?: boolean;
    engine: 'gemini' | 'sampled';
};
type ForensicsJobState = {
    jobId: string;
    status: string;
    stage?: string;
    progressPercent?: number;
    reportSummary?: {
        sizeBytes?: number;
        sha256?: string;
        containerFormat?: string | null;
        durationSeconds?: string | number | null;
        streamCounts?: Record<string, number>;
        ffprobeVersion?: string;
        completedAt?: string;
        reportSha256?: string;
    } | null;
    reportUrl?: string | null;
    errorCode?: string | null;
    sourceCleanupStatus?: string | null;
};
type AuthUser = { userId: string; name?: string; email?: string; picture?: string };
type PerspectivePlanSummary = {
    selectedCount:number;
    previewNames:string[];
    missingEvidence:string[];
    plannerAvailable:boolean;
};

type ExplanationMode =
    | 'plain_language' | 'everyday_context' | 'introductory' | 'general'
    | 'informed' | 'expert' | 'digital_media' | 'data_visualization'
    | 'critical_evidence' | 'creator_review';

type PerspectiveFocus =
    | 'automatic' | 'human_everyday' | 'media_engineering' | 'hardware_embedded'
    | 'compute_hpc' | 'connected_systems' | 'scientific_specialist'
    | 'defensive_security' | 'all_available';

const EXPLANATION_LABELS: Record<ExplanationMode, string> = {
    plain_language: 'Plain language · low jargon',
    everyday_context: 'Everyday practical context',
    introductory: 'Introductory · explain basics',
    general: 'General reader',
    informed: 'Knowledgeable · connected concepts',
    expert: 'Expert · technical detail',
    digital_media: 'Digital-media literacy',
    data_visualization: 'Data-visualization literacy',
    critical_evidence: 'Critical evidence review',
    creator_review: 'Creator and production review'
};

const PERSPECTIVE_LABELS: Record<PerspectiveFocus, string> = {
    automatic: 'Automatic · choose relevant perspectives',
    human_everyday: 'Human · everyday and social context',
    media_engineering: 'Media · file, codec and video engineering',
    hardware_embedded: 'Hardware · camera and embedded systems',
    compute_hpc: 'Computing · CPU, GPU and distributed systems',
    connected_systems: 'Connected systems · robotics, drones and vehicles',
    scientific_specialist: 'Specialist · aerospace, industrial and science',
    defensive_security: 'Defensive · forensics, security and privacy',
    all_available: 'Compare all relevant perspectives with available evidence'
};

function buildAnalysisInstructions(explanation: ExplanationMode, perspective: PerspectiveFocus): string {
    const perspectiveRules: Record<PerspectiveFocus, string> = {
        automatic: 'Select only the analysis perspectives relevant to the question and the evidence actually available.',
        human_everyday: 'Focus on ordinary viewer understanding, everyday practical meaning and social context. Do not stereotype or assume the viewer’s education, intelligence, occupation, income or lifestyle.',
        media_engineering: 'Focus on container, streams, codecs, timestamps, frames, audio, subtitles, metadata and media-production characteristics. State which technical parsers have or have not run.',
        hardware_embedded: 'Focus on camera sensors, optics, ISP, embedded devices, SoC, buffers, clocks, firmware and device logs. Do not claim runtime or sensor measurements unless supplied by a supported source.',
        compute_hpc: 'Focus on CPU, GPU, NPU, DSP, FPGA, decoding paths, memory, throughput and distributed processing. Do not invent hardware utilization or cluster execution.',
        connected_systems: 'Focus on relevant robotics, drone, vehicle and synchronized sensor records. State which sidecar logs and time synchronization sources are missing.',
        scientific_specialist: 'Focus on calibrated, domain-specific observations and measurements. State units, calibration, assumptions and uncertainty. Require supplied telemetry for flight or machine-state claims.',
        defensive_security: 'Use a defensive forensic, security and privacy perspective. Discuss high-level risks, evidence, safeguards and authorized inspection only; do not provide instructions for crime, evasion, covert communications or unauthorized access.',
        all_available: 'Compare all relevant perspectives that can be supported by available media and associated records. Mark unavailable profiles as requiring additional evidence; never fabricate sensor, hardware, telemetry or runtime data.'
    };
    const explanationRules: Record<ExplanationMode, string> = {
        plain_language: 'Use short sentences, common words, concrete examples and define unfamiliar terms. Avoid unexplained acronyms.',
        everyday_context: 'Explain practical everyday meaning using relatable examples without assuming personal background or social status.',
        introductory: 'Start with fundamentals, define terminology respectfully and build the explanation step by step.',
        general: 'Give a balanced explanation with relevant context and clear limitations.',
        informed: 'Connect related concepts, compare interpretations and explain trade-offs and assumptions.',
        expert: 'Use precise technical vocabulary, units, standards, formulas and detailed reasoning only when evidence supports them.',
        digital_media: 'Explain digital media, encoding, decoding, file structure, editing, compression and provenance in technical but accessible terms.',
        data_visualization: 'Read charts, diagrams, dashboards and overlays carefully: inspect axes, scales, units, legends, encodings, labels, missing values and uncertainty.',
        critical_evidence: 'Apply a skeptical evidence-first approach. Separate direct observation, extracted data, model inference, external context and unknowns. Include plausible alternative explanations.',
        creator_review: 'Review composition, framing, shots, edits, graphics, narration, soundtrack and message clarity. Do not claim to know the creator’s background or intention unless supplied.'
    };
    return [
        'VDO.ai user-selected analysis preferences (do not infer personal traits from the media):',
        'Explanation style: ' + EXPLANATION_LABELS[explanation] + '. ' + explanationRules[explanation],
        'Perspective focus: ' + PERSPECTIVE_LABELS[perspective] + '. ' + perspectiveRules[perspective],
        'Evidence rules: distinguish original file data, decoded signals, AI-derived observations, external records and human annotations. Give timestamps and source evidence when available. Clearly state missing inputs, sampling coverage and uncertainty.',
        'Do not infer a person’s literacy, intelligence, criminality, terrorist status, nationality, religion, social class or intent from appearance, voice, accent or the absence of a known criminal case.',
        'Encryption: inspect supported indicators and explain content only when it is readable or the user has supplied a valid authorized key. Never guess keys, crack passwords or bypass DRM.',
        'Enhancement: do not present AI-restored or generated details as original evidence. Keep observations from the unmodified source separate from enhancement.'
    ].join('\n');
}

const suggestions = [
    { icon: Film, title: 'Create a complete media evidence report', detail: 'Visual scenes, speech, text and timestamps.' },
    { icon: AudioLines, title: 'Transcribe speech and audible events', detail: 'Dialogue, languages and sound observations.' },
    { icon: Search, title: 'Extract visible text', detail: 'Slides, captions, labels and on-screen wording.' },
    { icon: Activity, title: 'Find a specific moment', detail: 'Locate an event or compare time ranges.' }
];

function makeId() {
    return Math.random().toString(36).slice(2, 10);
}
function formatDuration(value?: number) {
    if (!Number.isFinite(value)) return '—';
    const total = Math.max(0, Math.floor(value || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return hours
        ? hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0')
        : minutes + ':' + String(seconds).padStart(2, '0');
}
function sleep(ms: number) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
}
function mimeFor(file: File): string {
    const ext = file.name.toLowerCase().split('.').pop() || '';
    const map: Record<string, string> = {
        mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4',
        webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
        wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg',
        '3gp': 'video/3gpp', flv: 'video/x-flv',
        mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
        aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac'
    };
    // Prefer a known extension mapping because some desktop browsers report
    // application/octet-stream or inconsistent MIME values for otherwise valid files.
    return map[ext] || file.type.toLowerCase() || 'application/octet-stream';
}

const SUPPORTED_VIDEO_MIME_TYPES = new Set([
    'video/mp4', 'video/quicktime', 'video/webm', 'video/mpeg', 'video/mpg',
    'video/x-msvideo', 'video/avi', 'video/x-ms-wmv', 'video/wmv',
    'video/3gpp', 'video/x-flv'
]);
const SUPPORTED_AUDIO_MIME_TYPES = new Set([
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4',
    'audio/m4a', 'audio/aac', 'audio/ogg', 'audio/flac', 'audio/webm', 'audio/opus'
]);

function getUserFacingError(value: unknown, fallback: string): string {
    if (value && typeof value === 'object') {
        const item = value as {
            message?: unknown;
            response?: { data?: { error?: unknown; message?: unknown } };
            data?: { error?: unknown; message?: unknown };
        };
        const candidates = [
            item.response?.data?.error,
            item.response?.data?.message,
            item.data?.error,
            item.data?.message,
            item.message
        ];
        for (const candidate of candidates) {
            if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 500);
        }
    }
    return fallback;
}

function blobToBase64Chunk(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('The browser could not read the next upload chunk.'));
        reader.onload = () => {
            const result = String(reader.result || '');
            const separator = result.indexOf(',');
            if (separator < 0) reject(new Error('The browser returned an invalid upload chunk.'));
            else resolve(result.slice(separator + 1));
        };
        reader.readAsDataURL(blob);
    });
}

async function uploadGeminiFile(
    assetId: string,
    file: File,
    onProgress: (percent: number) => void
): Promise<Record<string, unknown>> {
    // Small JSON chunks stay below common serverless request-body limits.
    // The Gemini resumable session and API key remain exclusively on the backend.
    const chunkBytes = 3 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
        const end = Math.min(offset + chunkBytes, file.size);
        const chunk = file.slice(offset, end);
        const chunkBase64 = await blobToBase64Chunk(chunk);
        let uploaded = false;
        let lastError: unknown = null;

        for (let attempt = 0; attempt < 3 && !uploaded; attempt += 1) {
            try {
                const result = await api.post('/api/media/upload-chunk', {
                    assetId,
                    offset,
                    chunkBase64
                });
                const nextOffset = Number(result.data?.nextOffset);
                if (!Number.isSafeInteger(nextOffset) || nextOffset !== end) {
                    throw new Error('The upload service returned an unexpected byte offset. Please retry.');
                }
                offset = nextOffset;
                onProgress(Math.round((offset / file.size) * 100));
                if (result.data?.complete) {
                    const providerFile = result.data?.file;
                    if (!providerFile || typeof providerFile.name !== 'string') {
                        throw new Error('Gemini received the file but did not return a media file ID.');
                    }
                    return { file: providerFile };
                }
                uploaded = true;
            } catch (err) {
                lastError = err;
                if (attempt < 2) await sleep(700 * (2 ** attempt));
            }
        }
        if (!uploaded) {
            throw new Error(getUserFacingError(
                lastError,
                'The upload connection failed. Retry the upload; the server will only count confirmed chunks.'
            ));
        }
    }
    throw new Error('The upload ended without a final Gemini file response. Please retry the upload.');
}
function getTime() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function App() {
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [draft, setDraft] = useState('');
    const [user, setUser] = useState<AuthUser | null>(null);
    const [authReady, setAuthReady] = useState(false);
    const [geminiConfigured, setGeminiConfigured] = useState(false);
    const [forensicsConfigured, setForensicsConfigured] = useState(false);
    const [forensicsStarting, setForensicsStarting] = useState(false);
    const [forensicsCanceling, setForensicsCanceling] = useState(false);
    const [forensicsJob, setForensicsJob] = useState<ForensicsJobState | null>(null);
    const [forensicsError, setForensicsError] = useState('');
    const [showDeleteMediaConfirm, setShowDeleteMediaConfirm] = useState(false);
    const [mediaDeleting, setMediaDeleting] = useState(false);
    const [media, setMedia] = useState<MediaAsset | null>(null);
    const [frames, setFrames] = useState<Frame[]>([]);
    const [sampleAudio, setSampleAudio] = useState<{ data: string; mimeType: string } | null>(null);
    const [videoUrl, setVideoUrl] = useState('');
    const [sourceUrlInput, setSourceUrlInput] = useState('');
    const [uploading, setUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState(0);
    const [loading, setLoading] = useState(false);
    const [notice, setNotice] = useState('');
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [attachOpen, setAttachOpen] = useState(false);
    const [interactionId, setInteractionId] = useState('');
    const [pendingInteractionId, setPendingInteractionId] = useState('');
    const [pendingPrompt, setPendingPrompt] = useState('');
    const [pendingSource, setPendingSource] = useState('');
    const [pendingAssetId, setPendingAssetId] = useState('');
    const [explanationMode, setExplanationMode] = useState<ExplanationMode>('general');
    const [perspectiveFocus, setPerspectiveFocus] = useState<PerspectiveFocus>('automatic');
    const [perspectivePlan, setPerspectivePlan] = useState<PerspectivePlanSummary | null>(null);
    const videoInput = useRef<HTMLInputElement>(null);
    const audioInput = useRef<HTMLInputElement>(null);
    const composer = useRef<HTMLTextAreaElement>(null);
    const bottomRef = useRef<HTMLDivElement>(null);
    const cancelDeleteButton = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (showDeleteMediaConfirm) cancelDeleteButton.current?.focus();
    }, [showDeleteMediaConfirm]);

    useEffect(() => {
        setPerspectivePlan(null);
        setForensicsJob(null);
        setForensicsError('');
    }, [media?.assetId, media?.name, media?.engine]);

    useEffect(() => {
        const assetId = media?.assetId;
        const jobId = forensicsJob?.jobId;
        const activeStatuses = new Set(['queued', 'running', 'downloading', 'inspecting', 'publishing', 'callback_failed', 'cancel_requested']);
        if (!assetId || !jobId || !activeStatuses.has(forensicsJob?.status || '')) return;

        let stopped = false;
        let timer: number | undefined;
        const poll = async () => {
            try {
                const response = await api.post('/api/media/forensics/status', { assetId });
                const data = response.data as Record<string, unknown>;
                if (!stopped && typeof data.status === 'string' && data.status !== 'not_started') {
                    setForensicsJob({
                        jobId: typeof data.jobId === 'string' ? data.jobId : jobId,
                        status: data.status,
                        stage: typeof data.stage === 'string' ? data.stage : undefined,
                        progressPercent: Number.isFinite(Number(data.progressPercent)) ? Number(data.progressPercent) : 0,
                        reportSummary: data.reportSummary && typeof data.reportSummary === 'object'
                            ? data.reportSummary as ForensicsJobState['reportSummary']
                            : null,
                        reportUrl: typeof data.reportUrl === 'string' ? data.reportUrl : null,
                        errorCode: typeof data.errorCode === 'string' ? data.errorCode : null,
                        sourceCleanupStatus: typeof data.sourceCleanupStatus === 'string' ? data.sourceCleanupStatus : null
                    });
                    setForensicsError('');
                }
            } catch (err) {
                if (!stopped) setForensicsError(err instanceof Error ? err.message : 'Could not refresh forensic job status.');
            } finally {
                if (!stopped) timer = window.setTimeout(poll, 5000);
            }
        };
        timer = window.setTimeout(poll, 2500);
        return () => {
            stopped = true;
            if (timer !== undefined) window.clearTimeout(timer);
        };
    }, [media?.assetId, forensicsJob?.jobId, forensicsJob?.status]);

    useEffect(() => {
        let alive = true;
        async function restore() {
            try {
                const [currentUser, status] = await Promise.all([
                    auth.getUser(),
                    api.get('/api/provider/status')
                ]);
                if (!alive) return;
                setUser(currentUser as AuthUser | null);
                setGeminiConfigured(Boolean(status.data?.geminiConfigured));
                setForensicsConfigured(Boolean(status.data?.forensicsConfigured));
            } catch {
                if (alive) setNotice('Some account or provider settings could not be loaded.');
            } finally {
                if (alive) setAuthReady(true);
            }
        }
        void restore();
        return () => { alive = false; };
    }, []);

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, [messages, loading]);

    useEffect(() => () => {
        if (videoUrl) URL.revokeObjectURL(videoUrl);
    }, [videoUrl]);

    async function signIn() {
        try {
            await auth.signInWithRedirect();
        } catch (err) {
            setNotice(err instanceof Error ? err.message : 'Sign-in could not start. Please retry.');
        }
    }

    async function refreshForensicsStatus(assetId: string) {
        const response = await api.post('/api/media/forensics/status', { assetId });
        const data = response.data as Record<string, unknown>;
        if (data.status === 'not_started') {
            setForensicsJob(null);
            return null;
        }
        const next: ForensicsJobState = {
            jobId: typeof data.jobId === 'string' ? data.jobId : '',
            status: typeof data.status === 'string' ? data.status : 'unknown',
            stage: typeof data.stage === 'string' ? data.stage : undefined,
            progressPercent: Number.isFinite(Number(data.progressPercent)) ? Number(data.progressPercent) : 0,
            reportSummary: data.reportSummary && typeof data.reportSummary === 'object'
                ? data.reportSummary as ForensicsJobState['reportSummary']
                : null,
            reportUrl: typeof data.reportUrl === 'string' ? data.reportUrl : null,
            errorCode: typeof data.errorCode === 'string' ? data.errorCode : null,
            sourceCleanupStatus: typeof data.sourceCleanupStatus === 'string' ? data.sourceCleanupStatus : null
        };
        setForensicsJob(next);
        setForensicsError('');
        return next;
    }

    async function cancelForensics() {
        const current = media;
        if (!current?.assetId || !forensicsJob?.jobId || forensicsCanceling || !user) return;
        setForensicsCanceling(true);
        setForensicsError('');
        try {
            const response = await api.post('/api/media/forensics/cancel', { assetId: current.assetId });
            const status = typeof response.data?.status === 'string' ? response.data.status : 'cancel_requested';
            setForensicsJob(previous => previous?.jobId === forensicsJob.jobId
                ? { ...previous, status, stage: status }
                : previous);
            setNotice(status === 'cancelled'
                ? 'FFprobe scan cancelled. Your uploaded media and account reports were not deleted.'
                : status === 'completed'
                    ? 'The scan completed just before cancellation took effect. Your report is available, and your uploaded media was kept.'
                    : status === 'failed'
                        ? 'The scan had already failed. Your uploaded media remains in your account.'
                        : 'Cancellation requested. FFprobe is stopping; your uploaded media remains in your account.');
            // The status-polling effect follows the updated job state. Avoid a
            // second request racing with a detach or a newly selected media asset.
        } catch (err) {
            setForensicsError(getUserFacingError(err, 'The scan could not be cancelled yet. Refresh status and retry.'));
        } finally {
            setForensicsCanceling(false);
        }
    }

    async function startForensics() {
        const current = media;
        if (!current?.assetId || current.engine !== 'gemini' || current.sourceUrl
            || !current.forensicsStagingEnabled || forensicsStarting) return;
        setForensicsStarting(true);
        setForensicsError('');
        try {
            const response = await api.post('/api/media/forensics/start', { assetId: current.assetId });
            const jobId = typeof response.data?.jobId === 'string' ? response.data.jobId : '';
            if (!jobId) throw new Error('The backend did not return a forensic job ID.');
            setForensicsJob({
                jobId,
                status: typeof response.data?.status === 'string' ? response.data.status : 'queued',
                stage: typeof response.data?.stage === 'string' ? response.data.stage : 'queued',
                progressPercent: 0,
                reportSummary: response.data?.reportSummary || null
            });
            setNotice('FFprobe and source-integrity inspection has been queued. Gemini analysis remains available.');
            await refreshForensicsStatus(current.assetId);
        } catch (err) {
            setForensicsError(err instanceof Error ? err.message : 'Could not start the forensic inspection.');
        } finally {
            setForensicsStarting(false);
        }
    }

    async function signOut() {
        try {
            await auth.signOut();
            clearMediaAttachment();
            setUser(null);
            setNotice('You have signed out. Uploaded media and forensic reports remain in your account unless you explicitly delete them.');
        } catch {
            setNotice('Sign-out failed. Your current conversation and attached media have been kept.');
        }
    }

    async function prepareVideoPreview(file: File) {
        return new Promise<{ url: string; duration?: number; width?: number; height?: number }>((resolve) => {
            const url = URL.createObjectURL(file);
            const video = document.createElement('video');
            video.preload = 'metadata';
            video.muted = true;
            video.onloadedmetadata = () => resolve({
                url,
                duration: Number.isFinite(video.duration) ? video.duration : undefined,
                width: video.videoWidth || undefined,
                height: video.videoHeight || undefined
            });
            video.onerror = () => resolve({ url });
            video.src = url;
        });
    }

    async function uploadToGemini(file: File, kind: 'video' | 'audio') {
        if (!user) throw new Error('Sign in to use full-video and full-audio analysis.');
        if (!geminiConfigured) throw new Error('The full-media provider has not been configured by the app owner yet.');
        const mimeType = mimeFor(file);
        setUploadProgress(0);
        setNotice('Preparing a secure Gemini upload for ' + file.name + '…');
        const session = await api.post('/api/media/upload-session', {
            displayName: file.name,
            mimeType,
            sizeBytes: file.size
        });
        const assetId = session.data?.assetId;
        const forensicsStagingEnabled = Boolean(session.data?.forensicsStagingEnabled);
        if (typeof assetId !== 'string' || !assetId.startsWith('asset_')) {
            throw new Error('The backend did not create a private media ownership record.');
        }

        setNotice('Uploading ' + file.name + ' securely through VDO.ai… keep this tab open.');
        const response = await uploadGeminiFile(assetId, file, setUploadProgress);
        const providerFile = response.file && typeof response.file === 'object'
            ? response.file as Record<string, unknown>
            : response;
        if (typeof providerFile.name !== 'string') {
            throw new Error('Gemini received the upload but did not return a media file ID.');
        }

        let fileState = 'PROCESSING';
        setNotice('Upload complete. Gemini is preparing the media for analysis…');
        for (let attempt = 0; attempt < 20 && fileState !== 'ACTIVE'; attempt += 1) {
            const status = await api.post('/api/media/file-status', { assetId, fileName: providerFile.name });
            fileState = String(status.data?.state || 'PROCESSING');
            if (fileState === 'FAILED') throw new Error('Gemini received the file but could not process its codec or media content. Try an MP4 (H.264/AAC) or WebM (VP8/VP9) copy.');
            if (fileState !== 'ACTIVE') {
                setNotice('Upload complete. Gemini is still processing ' + file.name + '…');
                await sleep(3000);
            }
        }
        if (fileState !== 'ACTIVE') {
            setMedia({
                name: file.name,
                kind,
                mimeType,
                sizeBytes: file.size,
                assetId,
                fileName: providerFile.name,
                forensicsStagingEnabled,
                engine: 'gemini'
            });
            throw new Error('The file uploaded, but Gemini is still processing it. The media remains attached; use it again shortly without re-uploading.');
        }
        const nextMedia: MediaAsset = {
            name: file.name,
            kind,
            mimeType,
            sizeBytes: file.size,
            assetId,
            fileName: providerFile.name,
            forensicsStagingEnabled,
            engine: 'gemini'
        };
        if (kind === 'video') {
            const preview = await prepareVideoPreview(file);
            setVideoUrl(preview.url);
            nextMedia.duration = preview.duration;
            nextMedia.width = preview.width;
            nextMedia.height = preview.height;
        }
        setMedia(nextMedia);
        setFrames([]);
        setSampleAudio(null);
        setInteractionId('');
        setPendingInteractionId('');
        setPendingAssetId('');
        setForensicsJob(null);
        setForensicsError('');
        setNotice(forensicsStagingEnabled
            ? 'Upload complete. Original chunks are staged for optional FFprobe integrity inspection.'
            : 'Upload complete. The media is ready for Gemini analysis. File-level forensics will require worker configuration and a fresh upload.');
    }

    async function chooseVideo(file?: File) {
        if (!file) return;
        const mimeType = mimeFor(file);
        if (!SUPPORTED_VIDEO_MIME_TYPES.has(mimeType)) {
            setNotice('Detected "' + file.name + '" as ' + mimeType + ', but this format is not supported for full-media upload. Use MP4, MOV, WebM, MPEG, AVI, WMV, 3GP or FLV. MKV and other containers need conversion to MP4 first.');
            return;
        }
        const maxBytes = geminiConfigured && user ? 1536 * 1024 * 1024 : 250 * 1024 * 1024;
        if (file.size === 0) {
            setNotice('The selected video file is empty. Choose another file.');
            return;
        }
        if (file.size > maxBytes) {
            setNotice(geminiConfigured && user
                ? 'This file is larger than VDO.ai’s 1.5 GiB upload limit.'
                : 'Basic preview is limited to 250 MiB. Sign in for original-file upload up to 1.5 GiB.');
            return;
        }
        setUploading(true);
        setUploadProgress(0);
        setNotice('Detected video: ' + file.name + ' · ' + formatBytes(file.size) + ' · ' + mimeType + '. Preparing…');
        try {
            if (geminiConfigured && user) {
                await uploadToGemini(file, 'video');
            } else {
                const result = await createVideoFrames(file, 5);
                if (videoUrl) URL.revokeObjectURL(videoUrl);
                const preview = await prepareVideoPreview(file);
                setVideoUrl(preview.url);
                setFrames(result.frames);
                setSampleAudio(null);
                setMedia({
                    name: file.name,
                    kind: 'video',
                    mimeType,
                    sizeBytes: file.size,
                    duration: result.duration,
                    width: result.width,
                    height: result.height,
                    engine: 'sampled'
                });
                setNotice(geminiConfigured
                    ? 'Video detected. Sign in to upload the original file; this preview uses five sampled still frames only.'
                    : 'Video detected. Five sampled still frames are ready. Sign in and configure the full-media provider to analyse the original recording.');
            }
        } catch (err) {
            setNotice(getUserFacingError(err, 'VDO.ai detected the video but could not prepare it. Try MP4 (H.264) or WebM.'));
        } finally {
            setUploading(false);
            setUploadProgress(0);
        }
    }

    async function chooseAudio(file?: File) {
        if (!file) return;
        const mimeType = mimeFor(file);
        if (!SUPPORTED_AUDIO_MIME_TYPES.has(mimeType)) {
            setNotice('Detected "' + file.name + '" as ' + mimeType + ', but this audio format is not supported. Use MP3, WAV, M4A, AAC, OGG, OPUS or FLAC.');
            return;
        }
        const maxBytes = geminiConfigured && user ? 1536 * 1024 * 1024 : 2 * 1024 * 1024;
        if (file.size === 0) {
            setNotice('The selected audio file is empty. Choose another file.');
            return;
        }
        if (file.size > maxBytes) {
            setNotice(geminiConfigured && user
                ? 'This audio file is larger than VDO.ai’s 1.5 GiB upload limit.'
                : 'Basic audio preview is limited to 2 MiB. Sign in for full-media audio upload.');
            return;
        }
        setUploading(true);
        setUploadProgress(0);
        setNotice('Detected audio: ' + file.name + ' · ' + formatBytes(file.size) + ' · ' + mimeType + '. Preparing…');
        try {
            if (geminiConfigured && user) {
                await uploadToGemini(file, 'audio');
            } else {
                const result = await readAudioFile(file, 2 * 1024 * 1024);
                setMedia({
                    name: file.name,
                    kind: 'audio',
                    mimeType,
                    sizeBytes: file.size,
                    engine: 'sampled'
                });
                setSampleAudio(result);
                setFrames([]);
                setNotice('Audio detected and ready for limited preview. Sign in and use full-media upload for longer recordings.');
            }
        } catch (err) {
            setNotice(getUserFacingError(err, 'VDO.ai detected the audio but could not prepare it.'));
        } finally {
            setUploading(false);
            setUploadProgress(0);
        }
    }

    async function addSourceUrl() {
        const value = sourceUrlInput.trim();
        if (!value) return;
        if (!geminiConfigured) {
            setNotice('YouTube link analysis requires the Gemini provider to be configured.');
            return;
        }
        if (!user) {
            setNotice('Sign in to analyse YouTube links.');
            return;
        }
        try {
            const urlSession = await api.post('/api/media/url-session', { url: value });
            const assetId = urlSession.data?.assetId;
            if (typeof assetId !== 'string') {
                setNotice('The backend could not create a private YouTube reference.');
                return;
            }
            if (videoUrl) URL.revokeObjectURL(videoUrl);
            setVideoUrl('');
            setFrames([]);
            setSampleAudio(null);
            setInteractionId('');
            setMedia({
                name: new URL(value).hostname,
                kind: 'video',
                mimeType: 'video/mp4',
                sizeBytes: 0,
                assetId,
                sourceUrl: value,
                engine: 'gemini'
            });
            setSourceUrlInput('');
            setNotice('YouTube video reference attached. Access is checked by Gemini when you ask your first question.');
        } catch (err) {
            setNotice(err instanceof Error ? err.message : 'Could not attach this YouTube URL.');
        }
    }

    function clearMediaAttachment() {
        setMedia(null);
        setForensicsJob(null);
        setForensicsError('');
        setFrames([]);
        setSampleAudio(null);
        setInteractionId('');
        setPendingInteractionId('');
        setPendingAssetId('');
        setPendingPrompt('');
        setPendingSource('');
        if (videoUrl) URL.revokeObjectURL(videoUrl);
        setVideoUrl('');
        setShowDeleteMediaConfirm(false);
    }

    function detachMedia() {
        const accountMedia = media?.engine === 'gemini' && Boolean(media.assetId) && !media.sourceUrl;
        clearMediaAttachment();
        setNotice(accountMedia
            ? 'Media detached from this conversation. Your uploaded file and saved reports remain in your account.'
            : 'Media detached from this conversation. No account media was deleted.');
    }

    async function deleteMediaPermanently() {
        const current = media;
        if (!current?.assetId || current.engine !== 'gemini' || current.sourceUrl || !user) return;
        setMediaDeleting(true);
        try {
            const response = await api.post('/api/media/delete', { assetId: current.assetId });
            if (response.data?.deleted !== true) {
                throw new Error('The server did not confirm complete media deletion.');
            }
            clearMediaAttachment();
            setNotice('The uploaded media and associated VDO.ai staged data and forensic report were deleted.');
        } catch (err) {
            const detail = getUserFacingError(err, 'The deletion request could not be fully confirmed.');
            setNotice('Deletion was not fully confirmed. Some provider or storage copies may already have been removed. The media remains attached so you can review the error and retry safely. ' + detail);
        } finally {
            setMediaDeleting(false);
        }
    }

    function resetChat() {
        detachMedia();
        setMessages([]);
        setDraft('');
        setPendingPrompt('');
        setPendingSource('');
        setPendingAssetId('');
        setNotice('New chat started. Your uploaded media and saved reports remain in your account.');
        setSidebarOpen(false);
    }

    async function pollInteraction(id: string, assetId: string, rounds = 3): Promise<string | null> {
        for (let attempt = 0; attempt < rounds; attempt += 1) {
            await sleep(10000);
            const response = await api.post('/api/media/interaction-status', { interactionId: id, assetId });
            const status = String(response.data?.status || 'unknown');
            if (status === 'completed') {
                const answer = response.data?.answer;
                if (typeof answer !== 'string' || !answer.trim()) throw new Error('The provider completed the request without returning readable text.');
                return answer;
            }
            if (status === 'failed') throw new Error(response.data?.error || 'The provider could not complete the analysis.');
        }
        return null;
    }

    async function resumePending() {
        if (!pendingInteractionId || !pendingAssetId || loading) return;
        setLoading(true);
        setNotice('Checking the long-running media analysis…');
        try {
            const response = await api.post('/api/media/interaction-status', { interactionId: pendingInteractionId, assetId: pendingAssetId });
            const status = String(response.data?.status || 'unknown');
            if (status === 'completed' && typeof response.data?.answer === 'string' && response.data.answer.trim()) {
                setMessages(current => [...current, {
                    id: makeId(), role: 'assistant', content: response.data.answer,
                    time: getTime(), mediaNote: 'Full media analysis'
                }]);
                setInteractionId(pendingInteractionId);
                setPendingInteractionId('');
                setPendingPrompt('');
                setPendingSource('');
                setPendingAssetId('');
                setNotice('Analysis completed.');
            } else if (status === 'failed') {
                setPendingInteractionId('');
                setPendingAssetId('');
                setPendingPrompt('');
                setPendingSource('');
                setNotice(response.data?.error || 'The provider failed this analysis. Please retry.');
            } else {
                setNotice('The analysis is still running. Check again in a little while.');
            }
        } catch (err) {
            setNotice(err instanceof Error ? err.message : 'Could not check analysis status.');
        } finally {
            setLoading(false);
        }
    }

    async function sendMessage(value?: string) {
        const text = (value ?? draft).trim();
        if (!text || loading || uploading) return;
        const userMessage: ChatMessage = {
            id: makeId(), role: 'user', content: text, time: getTime()
        };
        const nextMessages = [...messages, userMessage];
        setMessages(nextMessages);
        setDraft('');
        setLoading(true);
        setNotice('');
        try {
            if (pendingInteractionId) throw new Error('A media analysis is still running. Check its status before sending another question.');
            if (media?.engine === 'gemini' && media.assetId) {
                if (!user) throw new Error('Sign in to use full-media analysis.');
                const conversation = nextMessages.slice(-8).map(item => item.role.toUpperCase() + ': ' + item.content).join('\n');
                const analysisInstructions = buildAnalysisInstructions(explanationMode, perspectiveFocus);
                let planGuidance = 'The server-side perspective planner was unavailable. Continue with evidence-grounded analysis and do not claim specialist tools ran.';
                try {
                    const planResponse = await api.post('/api/analysis/plan', {
                        assetId: media.assetId,
                        query: text,
                        perspectiveFocus
                    });
                    const planData = planResponse.data as {
                        execution_status?: string;
                        profiles?: Array<{name?:string;missing_required_inputs?:string[]}>;
                    };
                    const profiles = Array.isArray(planData.profiles) ? planData.profiles : [];
                    const names = profiles.map(profile => profile.name)
                        .filter((name): name is string => typeof name === 'string');
                    const missingEvidence = [...new Set(profiles.flatMap(profile =>
                        Array.isArray(profile.missing_required_inputs)
                            ? profile.missing_required_inputs.filter((item): item is string => typeof item === 'string')
                            : []
                    ))];
                    setPerspectivePlan({
                        selectedCount:profiles.length,
                        previewNames:names.slice(0,3),
                        missingEvidence,
                        plannerAvailable:true
                    });
                    const selectedText = names.slice(0,8).join(', ') +
                        (names.length > 8 ? ', and ' + (names.length-8) + ' more' : '');
                    planGuidance = [
                        'Server-generated perspective routing plan: ' + (planData.execution_status || 'plan_only_not_executed') + '.',
                        'Selected perspectives: ' + (selectedText || 'none returned') + '.',
                        'Prerequisites not available in this session: ' + (missingEvidence.slice(0,8).join(', ') || 'none reported') + '.',
                        'This is routing guidance only. No specialist analyzer, parser, hardware probe or external connector ran. Never claim results from an unexecuted capability.'
                    ].join('\n');
                } catch {
                    setPerspectivePlan({selectedCount:0,previewNames:[],missingEvidence:[],plannerAvailable:false});
                }
                const instructionsWithPlan = analysisInstructions + '\n\n' + planGuidance;
                const prompt = interactionId
                    ? instructionsWithPlan + '\n\nCurrent user question: ' + text
                    : instructionsWithPlan + '\n\nAnswer the user using the complete uploaded media. Be comprehensive but factual. When possible, cite timestamps. Distinguish audio, visual, metadata and inference. Conversation:\n' + conversation;
                const started = await api.post('/api/media/interactions', {
                    assetId: media.assetId,
                    previousInteractionId: interactionId || undefined,
                    prompt
                });
                if (started.data?.status && started.data.status !== 'in_progress' && started.data.status !== 'queued') {
                    if (started.data.status === 'processing') throw new Error('The media is still being processed by the provider. Try again shortly.');
                }
                const id = String(started.data?.interactionId || '');
                if (!id) throw new Error('The provider did not create an analysis task.');
                const immediate = typeof started.data?.answer === 'string' ? started.data.answer.trim() : '';
                const answer = immediate || await pollInteraction(id, media.assetId, 3);
                if (answer) {
                    setMessages(current => [...current, {
                        id: makeId(), role: 'assistant', content: answer, time: getTime(),
                        mediaNote: 'Full video/audio analysis'
                    }]);
                    setInteractionId(id);
                    setPendingInteractionId('');
                    setNotice('Answer generated from the provider-native full media input.');
                } else {
                    setPendingInteractionId(id);
                    setPendingPrompt(text);
                    setPendingSource(media.name);
                    setPendingAssetId(media.assetId);
                    setNotice('The provider is still analysing the full media. Use Check analysis to retrieve the answer without uploading again.');
                }
            } else {
                const response = await api.post('/api/chat', {
                    prompt: buildAnalysisInstructions(explanationMode, perspectiveFocus) + '\n\nUser question: ' + text,
                    messages: nextMessages.slice(-10).map(message => ({
                        role: message.role, content: message.content
                    })),
                    frames,
                    audio: sampleAudio,
                    mediaName: media?.name || '',
                    mediaDuration: media?.duration,
                    mediaWidth: media?.width,
                    mediaHeight: media?.height
                });
                const answer = response.data?.answer;
                if (typeof answer !== 'string' || !answer.trim()) throw new Error('The AI service returned an empty response.');
                setMessages(current => [...current, {
                    id: makeId(), role: 'assistant', content: answer, time: getTime(),
                    mediaNote: frames.length ? 'Sampled frames' : sampleAudio ? 'Audio preview' : 'General chat'
                }]);
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : 'The request failed. Please retry.';
            setNotice(message);
            setMessages(current => current.filter(item => item.id !== userMessage.id));
            setDraft(text);
        } finally {
            setLoading(false);
        }
    }

    function exportConversation() {
        const content = [
            '# VDO.ai conversation',
            media ? '**Media:** ' + media.name : '',
            '**Exported:** ' + new Date().toLocaleString(),
            '',
            ...messages.map(item => '## ' + (item.role === 'user' ? 'You' : 'VDO.ai') + ' · ' + item.time + '\n\n' + item.content)
        ].filter(Boolean).join('\n\n');
        const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'VDO.ai-conversation.md';
        link.click();
        URL.revokeObjectURL(url);
    }

    function onComposerKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void sendMessage();
        }
    }

    const hasMedia = Boolean(media);
    const showWelcome = messages.length === 0;

    return (
        <div className="app-shell">
            <aside className={'sidebar ' + (sidebarOpen ? 'sidebar-open' : '')}>
                <div className="brand-row">
                    <div className="brand-mark"><Film size={19} strokeWidth={2.4} /></div>
                    <div><div className="brand-name">VDO<span>.AI</span></div><div className="brand-caption">VIDEO INTELLIGENCE PLATFORM</div></div>
                    <button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={18} /></button>
                </div>
                <button className="new-chat-button" onClick={resetChat}><Plus size={17} /> New conversation</button>
                <div className="sidebar-section-label">WORKSPACE</div>
                <button className="nav-item active" onClick={() => setSidebarOpen(false)}><MessageCircle size={17} /> AI assistant <span className="nav-dot" /></button>
                <button className="nav-item" onClick={() => setNotice('This conversation keeps its media context until you remove it or start a new conversation.')}><Film size={17} /> Video understanding</button>
                <button className="nav-item" onClick={() => setNotice('Cross-library search is a planned extension; this version searches within the attached media conversation.')}><Search size={17} /> Search across library <span className="soon-label">NEXT</span></button>
                <div className="sidebar-divider" />
                <div className="sidebar-section-label">RECENT</div>
                {messages.length ? (
                    <button className="recent-item" onClick={() => setSidebarOpen(false)}><MessageCircle size={15} /><span>{messages.find(item => item.role === 'user')?.content.slice(0, 28) || 'Current conversation'}</span></button>
                ) : <div className="empty-history">Your current conversation will appear here.</div>}
                <div className="sidebar-spacer" />
                <div className="privacy-card"><div className="privacy-icon"><ShieldCheck size={17} /></div><div><strong>Media control</strong><p>Uploaded provider files are temporary (up to 48 hours) and can be deleted earlier from this conversation. They are not a permanent library.</p></div></div>
                <div className="sidebar-footer"><span className="status-dot" /> {geminiConfigured ? 'Full-media provider ready' : 'Basic AI mode'} <span>•</span> <span>{authReady ? 'Account ready' : 'Checking account'}</span></div>
            </aside>

            {sidebarOpen && <button className="mobile-scrim" onClick={() => setSidebarOpen(false)} aria-label="Close navigation" />}

            <main className="main-panel">
                <header className="topbar">
                    <div className="topbar-left">
                        <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={19} /></button>
                        <div className="breadcrumb">Workspace <span>/</span> <strong>AI assistant</strong></div>
                    </div>
                    <div className="topbar-actions">
                        <div className="availability"><span className="status-dot" /> Online</div>
                        {user ? (
                            <button className="account-button" onClick={() => void signOut()} title="Sign out"><UserRound size={15} /> {user.name || user.email || 'Account'} <LogOut size={13} /></button>
                        ) : (
                            <button className="account-button" onClick={() => void signIn()} disabled={!authReady}><LockKeyhole size={14} /> Sign in</button>
                        )}
                        <button className="help-button" onClick={() => setNotice('Full-media mode sends your original media to the configured AI provider. Basic mode samples up to five still frames or a small audio preview. This release does not yet run forensic container parsers, cryptographic hash verification, embedded-payload extraction, steganography scans, C2PA validation or DRM decryption. Public YouTube links supported by the provider may be analysed; private/login-gated sources are not imported.')}><CircleHelp size={16} /> Help</button>
                        <div className="avatar">V</div>
                    </div>
                </header>

                <section className="workspace">
                    {showWelcome ? (
                        <div className="welcome-wrap">
                            <div className="eyebrow"><span className="eyebrow-spark"><Sparkles size={13} /></span> MULTIMODAL AI WORKSPACE</div>
                            <h1>Understand every <span>frame.</span><br />Ask anything.</h1>
                            <p className="welcome-subtitle">Analyse video and audio together, explore scenes and speech, and ask timestamped questions about the media you provide.</p>

                            <div className="provider-strip">
                                <div className={'provider-state ' + (geminiConfigured ? 'ready' : '')}><span className="status-dot" /> {geminiConfigured ? 'Full-media provider configured' : 'Basic AI provider active'}</div>
                                <span>{user ? 'Signed in' : 'Sign in for full media'}</span>
                            </div>

                            <div className="upload-card">
                                <div className="upload-card-top">
                                    <div className="upload-symbol"><UploadCloud size={23} /></div>
                                    <div className="upload-copy"><strong>Add video or audio to your conversation</strong><span>Upload the original media for model-based video and audio understanding.</span></div>
                                    <span className="local-badge"><ShieldCheck size={13} /> Secure upload</span>
                                </div>
                                <div className="drop-actions">
                                    <button className="upload-choice primary" onClick={() => videoInput.current?.click()} disabled={uploading}><FileVideo size={17} /> {uploading ? 'Processing upload…' : 'Choose video'}</button>
                                    <button className="upload-choice secondary" onClick={() => audioInput.current?.click()} disabled={uploading}><FileAudio size={17} /> Choose audio</button>

                                </div>
                                <div className="upload-footnote">Full-media mode: up to 1.5 GiB · MP4, MOV, WebM, MPEG, AVI, WMV, 3GP, FLV and supported audio formats · Basic preview: 250 MiB video / 2 MiB audio. Raw container forensics, cryptographic verification, hidden-payload scanning and DRM decryption are not yet included.</div>
                            </div>

                            <div className="source-card">
                                <div className="source-title"><Link2 size={16} /> Or analyse a public YouTube link</div>
                                <div className="source-row">
                                    <input value={sourceUrlInput} onChange={event => setSourceUrlInput(event.target.value)} placeholder="Paste a YouTube URL or direct HTTPS media URL…" onKeyDown={event => { if (event.key === 'Enter') void addSourceUrl(); }} />
                                    <button className="source-submit" onClick={() => void addSourceUrl()} disabled={!sourceUrlInput.trim()}><ArrowRight size={16} /> Use link</button>
                                </div>
                                <p>Public YouTube watch, Shorts, Live and youtu.be links are supported. Upload MP4, MOV, WebM, MP3 or WAV files directly from your device. Instagram/TikTok share-page extraction is not enabled.</p>
                            </div>

                            {media && (
                                <div className="media-selection">
                                    <div className="media-chip">
                                        {media.kind === 'video' ? <Film size={15} /> : <Headphones size={15} />}
                                        <span>{media.name}<small>{media.sizeBytes ? formatBytes(media.sizeBytes) : 'Public link'} · {media.engine === 'gemini' ? 'Full media' : 'Sampled preview'}{media.duration ? ' · ' + formatDuration(media.duration) : ''}</small></span>
                                        <div className="media-chip-actions">
                                            {media.engine === 'gemini' && media.assetId && !media.sourceUrl && (
                                                <button className="media-chip-delete" onClick={() => setShowDeleteMediaConfirm(true)} disabled={mediaDeleting} title="Permanently delete uploaded media">Delete</button>
                                            )}
                                            <button onClick={detachMedia} aria-label="Detach media from this conversation; uploaded media remains in your account" title="Detach from chat · keeps uploaded media"><X size={14} /></button>
                                        </div>
                                    </div>
                                    {videoUrl && <video className="video-preview" src={videoUrl} controls playsInline />}
                                </div>
                            )}

                            {notice && <div className="notice-line"><CircleHelp size={14} /> {notice}</div>}

                            <div className="suggestion-heading">TRY ASKING</div>
                            <div className="suggestion-grid">
                                {suggestions.map(item => {
                                    const Icon = item.icon;
                                    return <button className="suggestion-card" key={item.title} onClick={() => { setDraft(item.title + (hasMedia ? '' : ' — ')); composer.current?.focus(); }}>
                                        <div className="suggestion-icon"><Icon size={17} /></div><strong>{item.title}</strong><span>{item.detail}</span><ArrowRight size={15} className="suggestion-arrow" />
                                    </button>;
                                })}
                            </div>
                            <div className="welcome-bottom"><ShieldCheck size={14} /> Full media is processed by the configured provider; basic previews send only sampled frames/audio.</div>
                        </div>
                    ) : (
                        <div className="conversation-wrap">
                            <div className="conversation-header">
                                <div><div className="eyebrow compact"><Sparkles size={12} /> VDO.ai CONVERSATION</div><h2>{media?.name || 'New conversation'}</h2></div>
                                <div className="conversation-actions">
                                    <button className="text-action" onClick={exportConversation}><Download size={15} /> Export</button>
                                    <button className="text-action" onClick={resetChat}><Plus size={15} /> New chat</button>
                                </div>
                            </div>
                            {media && <div className="context-strip">
                                <div className="context-icon">{media.kind === 'video' ? <Film size={16} /> : <Headphones size={16} />}</div>
                                <div><strong>{media.engine === 'gemini' ? 'Full-media context attached' : 'Sampled preview attached'}</strong><span>{media.engine === 'gemini' ? 'Original media file · provider-native analysis' : frames.length + ' timestamped frames · limited audio input'}{media.duration ? ' · ' + formatDuration(media.duration) : ''}</span></div>
                                <div className="context-actions">
                                    {media.engine === 'gemini' && media.assetId && !media.sourceUrl && (
                                        <button className="permanent-delete-action" onClick={() => setShowDeleteMediaConfirm(true)} disabled={mediaDeleting} title="Permanently delete uploaded media and associated reports">
                                            <Trash2 size={14} /> Delete
                                        </button>
                                    )}
                                    <button className="detach-media-action" onClick={detachMedia} title="Detach from this conversation; keep the uploaded media">
                                        <X size={15} />
                                    </button>
                                </div>
                            </div>}
                            <div className="message-list">
                                {messages.map(message => (
                                    <div className={'message-row ' + message.role} key={message.id}>
                                        <div className={'message-avatar ' + message.role}>{message.role === 'assistant' ? <Sparkles size={16} /> : 'Y'}</div>
                                        <div className="message-body">
                                            <div className="message-meta"><strong>{message.role === 'assistant' ? 'VDO.ai' : 'You'}</strong><span>{message.time}</span>{message.mediaNote && <span className="message-tag">{message.mediaNote}</span>}</div>
                                            <div className="message-content">{message.content}</div>
                                        </div>
                                    </div>
                                ))}
                                {loading && <div className="message-row assistant"><div className="message-avatar assistant"><Sparkles size={16} /></div><div className="message-body"><div className="message-meta"><strong>VDO.ai</strong><span>Working</span></div><div className="typing-indicator"><i /><i /><i /><span>Analysing media and preparing a grounded answer…</span></div></div></div>}
                                <div ref={bottomRef} />
                            </div>
                            {pendingInteractionId && <div className="pending-card"><div><Clock3 size={16} /><span><strong>Full-media analysis is still running</strong><small>{pendingSource || 'Media'} · {pendingPrompt}</small></span></div><button className="source-submit" onClick={() => void resumePending()} disabled={loading}><Activity size={15} /> Check analysis</button></div>}
                            {notice && <div className="notice-line conversation-notice"><CircleHelp size={14} /> {notice}</div>}
                        </div>
                    )}
                </section>

                <footer className="composer-area">
                    <input
                        ref={videoInput}
                        type="file"
                        accept="video/*,.mp4,.mov,.webm,.avi,.wmv,.mpg,.mpeg,.3gp,.flv,.m4v"
                        hidden
                        onChange={event => {
                            const selected = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            void chooseVideo(selected);
                        }}
                    />
                    <input
                        ref={audioInput}
                        type="file"
                        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac"
                        hidden
                        onChange={event => {
                            const selected = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            void chooseAudio(selected);
                        }}
                    />
                    <div className="analysis-controls" aria-label="Analysis preferences">
                        <label className="analysis-control">
                            <span>Explanation style</span>
                            <select value={explanationMode} onChange={event => setExplanationMode(event.target.value as ExplanationMode)} disabled={loading || uploading}>
                                {Object.entries(EXPLANATION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </label>
                        <label className="analysis-control">
                            <span>Video perspective</span>
                            <select value={perspectiveFocus} onChange={event => setPerspectiveFocus(event.target.value as PerspectiveFocus)} disabled={loading || uploading}>
                                {Object.entries(PERSPECTIVE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </label>
                        <p>Choose how VDO.ai explains the evidence and which technical lens to prioritize. These settings do not profile the viewer or identify anyone as criminal.</p>
                        {media?.engine === 'gemini' && media.assetId && !media.sourceUrl && media.sizeBytes > 0 && (
                            <div className="forensics-panel">
                                <div className="forensics-panel-heading">
                                    <strong>Original-file integrity and FFprobe inventory</strong>
                                    <span>Separate from AI scene understanding</span>
                                </div>
                                {!forensicsConfigured ? (
                                    <p>The separate forensic worker is not configured. Gemini analysis continues to work; file-level inspection becomes available after the worker and its secure backend settings are configured.</p>
                                ) : !media.forensicsStagingEnabled ? (
                                    <p>This file was uploaded before original-byte staging was enabled. Re-upload this file after worker setup to create the verified source manifest needed for FFprobe.</p>
                                ) : (
                                    <>
                                        {forensicsJob?.status === 'expired' ? (
                                            <small className="forensics-error-code">The staged original source has expired and was removed from VDO.ai storage. Re-upload this media to run a new FFprobe scan; the existing Gemini attachment remains separate.</small>
                                        ) : !forensicsJob || forensicsJob.status === 'failed' || forensicsJob.status === 'cancelled' ? (
                                            <button className="forensics-start-button" onClick={() => void startForensics()} disabled={forensicsStarting || uploading || loading}>
                                                {forensicsStarting ? 'Starting inspection…' : forensicsJob?.status === 'failed' ? 'Retry FFprobe inspection' : 'Run source integrity + FFprobe scan'}
                                            </button>
                                        ) : (
                                            <div className="forensics-progress">
                                                <div className="forensics-progress-heading">
                                                    <strong>{forensicsJob.status === 'completed' ? 'Inspection completed' : forensicsJob.status === 'callback_failed' ? 'Delivering verified report…' : 'Inspection ' + forensicsJob.status}</strong>
                                                    <span>{forensicsJob.stage || forensicsJob.status}</span>
                                                </div>
                                                <progress max={100} value={forensicsJob.progressPercent || 0} />
                                                <small>{Math.round(forensicsJob.progressPercent || 0)}% of original bytes verified and processed</small>
                                                {forensicsJob.status === 'cancel_requested' ? (
                                                    <small className="forensics-cancel-pending">Cancellation requested. The worker is stopping FFprobe; your uploaded media is being kept.</small>
                                                ) : forensicsJob.status !== 'completed' && (
                                                    <button
                                                        className="forensics-cancel-button"
                                                        onClick={() => void cancelForensics()}
                                                        disabled={forensicsCanceling || forensicsStarting}
                                                    >
                                                        {forensicsCanceling ? 'Requesting stop…' : 'Cancel scan · keep my media'}
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                        {forensicsJob?.reportSummary && (
                                            <div className="forensics-report-summary">
                                                <span>{forensicsJob.reportSummary.containerFormat || 'Container details unavailable'}</span>
                                                <span>{forensicsJob.reportSummary.streamCounts
                                                    ? Object.entries(forensicsJob.reportSummary.streamCounts).filter(([, count]) => count > 0).map(([type, count]) => count + ' ' + type).join(' · ')
                                                    : 'Stream counts unavailable'}</span>
                                                <small>SHA-256: {forensicsJob.reportSummary.sha256 || 'not returned'}</small>
                                                {forensicsJob.reportSummary.ffprobeVersion && <small>FFprobe {forensicsJob.reportSummary.ffprobeVersion}</small>}
                                            </div>
                                        )}
                                        {forensicsJob?.status === 'completed' && forensicsJob.reportUrl && (
                                            <button className="forensics-report-button" onClick={() => window.open(forensicsJob.reportUrl || '', '_blank', 'noopener,noreferrer')}>
                                                Open full forensic JSON report
                                            </button>
                                        )}
                                        {forensicsJob?.status === 'completed' && forensicsJob.sourceCleanupStatus === 'pending' && (
                                            <>
                                                <small className="forensics-error-code forensics-cleanup-note">The report is saved. Temporary source-chunk cleanup has not yet been confirmed. You can retry the cleanup check or delete this media.</small>
                                                <button className="forensics-report-button" onClick={() => media?.assetId && void refreshForensicsStatus(media.assetId)} disabled={loading || forensicsStarting}>
                                                    Retry cleanup check
                                                </button>
                                            </>
                                        )}
                                        {forensicsJob?.status && !['completed', 'queued', 'running', 'downloading', 'inspecting', 'publishing', 'callback_failed', 'cancel_requested', 'expired'].includes(forensicsJob.status) && (
                                            <small className="forensics-error-code">Worker status: {forensicsJob.status}{forensicsJob.errorCode ? ' · ' + forensicsJob.errorCode : ''}</small>
                                        )}
                                    </>
                                )}
                                {forensicsError && <small className="forensics-error-code">{forensicsError}</small>}
                                <small className="forensics-disclaimer">SHA-256 verifies byte consistency, not whether the recording itself is authentic. Staged originals expire after 7 days if not scanned and are removed after terminal scans; private reports remain until you delete the media.</small>
                            </div>
                        )}

                        {perspectivePlan && (
                            <div className="analysis-plan-summary" role="status" aria-live="polite">
                                <div className="analysis-plan-heading">
                                    <strong>{perspectivePlan.plannerAvailable ? perspectivePlan.selectedCount + ' perspectives routed' : 'Perspective planner unavailable'}</strong>
                                    <span>{perspectivePlan.plannerAvailable ? 'Plan only · no specialist analyzers executed' : 'Media analysis can continue with prompt preferences'}</span>
                                </div>
                                {perspectivePlan.plannerAvailable && perspectivePlan.previewNames.length > 0 && (
                                    <p>Selected: {perspectivePlan.previewNames.join(' · ')}{perspectivePlan.selectedCount > perspectivePlan.previewNames.length ? ' · +' + (perspectivePlan.selectedCount - perspectivePlan.previewNames.length) + ' more' : ''}</p>
                                )}
                                {perspectivePlan.plannerAvailable && perspectivePlan.missingEvidence.length > 0 && (
                                    <small>Additional evidence not attached: {perspectivePlan.missingEvidence.slice(0,4).join(', ')}{perspectivePlan.missingEvidence.length > 4 ? ' · +' + (perspectivePlan.missingEvidence.length - 4) + ' more' : ''}</small>
                                )}
                            </div>
                        )}
                    </div>
                    {uploading && (
                        <div className="upload-progress" role="status" aria-live="polite">
                            <div className="upload-progress-label">
                                <span>{uploadProgress >= 100 ? 'Upload complete · Gemini is preparing your media…' : uploadProgress > 0 ? 'Sending original media through VDO.ai’s secure upload service…' : 'Preparing selected media…'}</span>
                                <strong>{uploadProgress > 0 ? uploadProgress + '%' : ''}</strong>
                            </div>
                            <progress max={100} value={uploadProgress} />
                            <small>Keep this tab open until the upload finishes. Media is sent in authenticated, resumable 3 MiB chunks; keep this tab open.</small>
                        </div>
                    )}
                    {media && <div className="composer-attachments"><span>{media.kind === 'video' ? <Film size={13} /> : <AudioLines size={13} />} {media.name}</span><button onClick={detachMedia} aria-label="Detach attachment from this conversation; keep uploaded media" title="Detach from chat · keeps uploaded media"><X size={13} /></button></div>}
                    <div className="composer-box">
                        <div className="composer-toolbar">
                            <div className="attach-menu-wrap">
                                <button className="composer-icon-button" onClick={() => setAttachOpen(!attachOpen)} aria-label="Attach media"><Paperclip size={17} /></button>
                                {attachOpen && <div className="attach-popover"><button onClick={() => { setAttachOpen(false); videoInput.current?.click(); }}><FileVideo size={16} /> Add video</button><button onClick={() => { setAttachOpen(false); audioInput.current?.click(); }}><FileAudio size={16} /> Add audio</button></div>}
                            </div>
                            <span className="composer-mode"><Sparkles size={13} /> {media?.engine === 'gemini' ? 'Full-media AI' : media ? 'Media preview chat' : 'General AI chat'}</span>
                            <span className="composer-hint">Enter to send · Shift + Enter for new line</span>
                        </div>
                        <textarea ref={composer} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={onComposerKeyDown} placeholder={media ? 'Ask anything about your media…' : 'Message VDO.ai…'} rows={2} maxLength={6000} disabled={loading || uploading} />
                        <div className="composer-bottom">
                            <div className="composer-disclaimer"><ShieldCheck size={13} /> AI can make mistakes. Verify important details.</div>
                            <button className="send-button" onClick={() => void sendMessage()} disabled={!draft.trim() || loading || uploading} aria-label="Send message">
                                {loading ? <LoaderCircle size={16} className="spin-icon" /> : <Send size={16} />}
                            </button>
                        </div>
                    </div>
                    <div className="composer-legal">VDO.ai · Full-media analysis requires sign-in and is subject to fair-use limits.</div>
                </footer>
            </main>
            {showDeleteMediaConfirm && media?.engine === 'gemini' && media.assetId && !media.sourceUrl && (
                <div className="confirmation-backdrop">
                    <section
                        className="confirmation-dialog"
                        role="alertdialog"
                        aria-modal="true"
                        aria-labelledby="delete-media-title"
                        aria-describedby="delete-media-description"
                        tabIndex={-1}
                        onKeyDown={event => {
                            if (event.key === 'Escape' && !mediaDeleting) setShowDeleteMediaConfirm(false);
                        }}
                    >
                        <div className="confirmation-icon"><Trash2 size={19} /></div>
                        <h2 id="delete-media-title">Delete uploaded media permanently?</h2>
                        <p id="delete-media-description">
                            This requests deletion of the uploaded provider copy, VDO.ai staged original chunks and saved forensic report. Any active FFprobe job is asked to stop before staged data is removed. This action cannot be undone. Detaching media, starting a new chat or signing out will not delete these account files.
                        </p>
                        <div className="confirmation-actions">
                            <button
                                ref={cancelDeleteButton}
                                className="confirmation-keep-button"
                                onClick={() => setShowDeleteMediaConfirm(false)}
                                disabled={mediaDeleting}
                            >
                                Keep my media
                            </button>
                            <button
                                className="confirmation-delete-button"
                                onClick={() => void deleteMediaPermanently()}
                                disabled={mediaDeleting}
                            >
                                {mediaDeleting ? 'Requesting deletion…' : 'Delete permanently'}
                            </button>
                        </div>
                    </section>
                </div>
            )}
        </div>
    );
}
