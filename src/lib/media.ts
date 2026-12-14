export type ExtractedFrame = {
  timestamp: string;
  data: string;
  mimeType: string;
};

function asTimestamp(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  if (hours > 0)
    return (
      hours +
      ':' +
      String(minutes).padStart(2, '0') +
      ':' +
      String(secs).padStart(2, '0')
    );
  return minutes + ':' + String(secs).padStart(2, '0');
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error('Could not read an extracted video frame.'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const separator = result.indexOf(',');
      if (separator < 0)
        reject(new Error('The browser returned an invalid image frame.'));
      else resolve(result.slice(separator + 1));
    };
    reader.readAsDataURL(blob);
  });
}

function waitForEvent(
  target: HTMLVideoElement,
  eventName: string,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(
        new Error(
          'The video could not be decoded by this browser. Try an MP4 (H.264) or WebM file.'
        )
      );
    }, timeoutMs);
    const onSuccess = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(
        new Error(
          'This video format or codec is not supported by your browser. Try MP4 (H.264) or WebM.'
        )
      );
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      target.removeEventListener(eventName, onSuccess);
      target.removeEventListener('error', onError);
    };
    target.addEventListener(eventName, onSuccess, { once: true });
    target.addEventListener('error', onError, { once: true });
  });
}

export async function createVideoFrames(
  file: File,
  count = 5
): Promise<{
  frames: ExtractedFrame[];
  duration: number;
  width: number;
  height: number;
}> {
  if (file.size === 0) throw new Error('This file is empty.');
  if (file.size > 250 * 1024 * 1024)
    throw new Error('Video files are limited to 250 MB.');
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await waitForEvent(video, 'loadedmetadata', 15000);
    const duration = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!Number.isFinite(duration) || duration <= 0 || !width || !height) {
      throw new Error('The video has no readable duration or dimensions.');
    }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context)
      throw new Error('Your browser cannot create a video frame canvas.');

    const timestamps = Array.from({ length: count }, (_, index) => {
      if (count === 1) return 0;
      return duration * (index / (count - 1)) * 0.95;
    });
    const frames: ExtractedFrame[] = [];

    for (const timestamp of timestamps) {
      if (Math.abs(video.currentTime - timestamp) > 0.02) {
        const seek = waitForEvent(video, 'seeked', 12000);
        video.currentTime = timestamp;
        await seek;
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          value =>
            value
              ? resolve(value)
              : reject(new Error('Could not extract a video frame.')),
          'image/jpeg',
          0.76
        );
      });
      frames.push({
        timestamp: asTimestamp(timestamp),
        data: await blobToBase64(blob),
        mimeType: 'image/jpeg',
      });
    }

    return { frames, duration, width, height };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

export async function readAudioFile(
  file: File,
  maxBytes: number
): Promise<{ data: string; mimeType: string }> {
  if (file.size === 0) throw new Error('This audio file is empty.');
  if (file.size > maxBytes)
    throw new Error(
      'Audio files are limited to 2 MB in this starter version. Trim or compress the file and retry.'
    );
  const mimeType = file.type || 'audio/mpeg';
  if (!mimeType.startsWith('audio/'))
    throw new Error('Choose a supported audio file.');
  const data = await blobToBase64(file);
  return { data, mimeType };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
