# VDO.ai FFprobe Inventory Worker

This is the first deterministic media-forensics component in the repository. It produces a local JSON inventory without uploading a file or calling an AI provider.

## What it does

- Computes SHA-256 before and after FFprobe by reading fixed-size blocks, so the file is not loaded fully into RAM; it flags a source whose hash changes during inspection.
- Uses FFprobe to inspect container format, duration, streams, audio/video/subtitle/data tracks, chapters, programs and exposed metadata.
- Lists attachment streams and subtitle streams.
- Reports possible encryption/protection markers only when they are visible in the FFprobe output.
- Preserves the original bytes and writes a JSON report.

## What it does not do

It does not extract arbitrary embedded attachments, decode DRM-protected content, bypass encryption, decrypt without a valid key, detect every hidden payload, perform steganography analysis, detect deepfakes or certify authenticity. No detected protection marker is not proof that a file is unencrypted.

## Requirements

- Python 3.10+
- FFmpeg/FFprobe installed and available on PATH.

## Run locally

```bash
python analyze.py /path/to/recording.mp4 --output report.json
```

The input file is opened for reading only; the CLI refuses an output path that resolves to the same file. The report can include metadata and tags that reveal personal information (for example, device or location fields). Store and share the JSON accordingly.

## Run tests

```bash
python -m unittest -v
```

The unit tests use synthetic metadata fixtures and do not require a real media file or FFprobe installation. A separate integration corpus is still required before production use.

## Container

Build:

```bash
docker build -t vdoai-ffprobe-worker .
```

Run with the source mounted read-only and output mounted separately:

```bash
docker run --rm --network none --read-only \
  --memory 1g --cpus 2 --pids-limit 64 \
  --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  -v "$PWD/media:/media:ro" -v "$PWD/reports:/reports:rw" \
  vdoai-ffprobe-worker /media/recording.mp4 --output /reports/report.json
```

The container is a starter boundary, not a complete sandbox. Production must also apply a hardened runtime profile, patched FFmpeg builds, seccomp/AppArmor where available, disk quotas, job timeouts, egress-deny policy and tenant-aware access controls.

## Large media

Hashing is streaming and FFprobe receives a file path, so this tool does not base64-encode or fully buffer a 5+ GB file. Actual processing time depends on container layout and the parser. This local worker does not implement cloud multipart upload, durable queues, transcoding, AI segmentation or the >5 GB cloud pipeline.
