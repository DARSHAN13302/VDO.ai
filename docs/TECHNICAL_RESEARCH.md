# VDO.ai Technical Research Register

Research snapshot: 15 December 2026. Recheck upstream docs, API limits, licences, model cards and dataset terms before each release. This is engineering research, not legal advice.

## 1. Containers and content

A video is a container of synchronized streams, not a single image stream. It may hold multiple video tracks, alternate audio languages, commentary, subtitle/caption tracks, chapters, timecodes, metadata, cover images, attachments, data tracks and encryption/protection metadata. File extensions and browser MIME values are only hints.

| Container family | Examples | What to inspect |
|---|---|---|
| ISO BMFF | MP4, M4V, MOV, 3GP, fragmented MP4 | boxes/atoms, tracks, edit lists, time bases, sample descriptions, timed metadata, protection boxes |
| EBML / Matroska | MKV, MKA, WebM | tracks, tags, chapters, cues, attachments, timestamps, encryption signalling |
| RIFF | AVI, WAV | chunks, stream headers, indexes, codec IDs, metadata |
| MPEG systems | MPEG-PS/TS, M2TS, VOB | programs, PIDs, timestamps, continuity and ancillary data |
| Other | FLV, ASF/WMV, MXF | stream layouts, descriptors, timecode, metadata |
| Audio | MP3, AAC, M4A, FLAC, WAV/RF64, Ogg, Opus | codec frames, tags, channels, rate, duration, chapters |
| Captions | SRT, WebVTT, ASS/SSA, TTML | text, styling, timing and language |

Codec families: AVC/H.264, HEVC/H.265, AV1, VP8/VP9, MPEG-1/2/4, MJPEG, ProRes, DNxHD/DNxHR; audio AAC, MP3, Opus, Vorbis, FLAC, PCM, AC-3/E-AC-3 and DTS. Actual capability depends on the chosen binary build and legal distribution constraints.

## 2. Deterministic parsers and processing engines

- FFmpeg/FFprobe: demuxing, decoding, packet/frame inspection, streams, timestamps and metadata. Build/version must be recorded. https://ffmpeg.org/ffprobe-all.html
- MediaInfo: independent container and stream report. https://github.com/MediaArea/MediaInfoLib
- ExifTool: camera/production and QuickTime/MP4 metadata complementing a real container parser. https://exiftool.org/
- OpenCV: frame processing, optical flow and image features; not a substitute for demuxing. https://opencv.org/
- PySceneDetect: scene boundaries, thumbnails and CSV/JSON outputs. https://www.scenedetect.com/docs/latest/
- Whisper: multilingual ASR, with segment/word timestamp capability depending on implementation. https://github.com/openai/whisper
- pyannote.audio: speaker-turn diarization; check model/weight access conditions. https://github.com/pyannote/pyannote-audio
- Tesseract/PaddleOCR: OCR of slides, captions, signs and screen recordings; preserve boxes and timestamps. https://github.com/tesseract-ocr/tessdoc
- Specialist sound-event models: sirens, alarms, impacts, applause, engines and environment sounds; evaluate per-class accuracy.

Log tool version, build flags, input hash, arguments, detected format, every stream, timebase, warning and output artifact hash. Preserve originals; process copies.

## 3. Hidden and embedded data

Inventory alternate tracks/languages, subtitles, chapters, tags, cover art and attachments; container metadata and codec extradata; unexpected/trailing bytes, malformed structures and parser warnings; signatures, checksums and C2PA stores; known content-protection markers. Never auto-fetch arbitrary playlist/metadata URLs.

RFC 9559's Matroska structure includes Info, Tracks, Chapters, Clusters, Cues, Attachments and Tags; MKV can contain many independent objects, not merely a video track. https://www.rfc-editor.org/rfc/rfc9559.html

Steganography research may check appended data, anomalous entropy, suspicious signatures, metadata irregularities, image-plane artifacts and audio-spectral patterns. There is no universal reliable detector; lossy compression, edits and noise can create false positives. Report methods, tool versions and analyst-reviewed evidence. Binwalk is primarily a firmware/binary carving tool, not a complete video forensic system.

## 4. Encryption / DRM boundary

ISO/IEC 23001-7:2023 defines Common Encryption formats for ISO BMFF, including AES-128 CTR/CBC protection signalling and metadata such as key IDs and initialization vectors. It does not provide the content key or define every DRM scheme. https://www.iso.org/standard/84637.html

The product should report supported encryption/protection indicators and exposed metadata. Without an authorized key or clear lawful copy, it cannot semantically decode encrypted samples. Do not bypass DRM, defeat licence checks, guess keys or extract secrets from protected clients. Encrypted bytes can still be fingerprinted and structurally inspected.

## 5. Provenance and authenticity

C2PA Content Credentials provide signed, tamper-evident provenance and editing-history signals; validate manifest structure, signatures/trust, content bindings and ingredients using a maintained implementation.

- https://spec.c2pa.org/specifications/specifications/2.5/specs/ContentCredentials.html
- https://spec.c2pa.org/specifications/specifications/2.5/specs/C2PA_Specification.html
- https://spec.c2pa.org/specifications/specifications/2.4/explainer/Explainer.html

C2PA is not a truth oracle: a valid provenance manifest does not prove the depicted event is truthful, and missing provenance does not prove manipulation. Deepfake detection is probabilistic.

## 6. Current Gemini video constraints

Google Cloud Gemini video-understanding documentation checked 15 December 2026:
- Gemini 3+ calls can accept up to 10 video files, subject to API/model constraints.
- Cloud Storage video inputs are limited to just under 2 GiB per file.
- Public HTTP/HTTPS video URLs in the documented Interactions API flow are limited to 15 MiB per file.
- Default video sampling is about 1 frame/second; audio about 1 Kbps mono. Rapid motion and subtle sound may be missed.
- Static processing can include both audio and video by default; advanced slicing/content layers depend on selected model/API.

Reference: https://docs.cloud.google.com/gemini/platform/models/capabilities/video-understanding

This is why VDO.ai's 1.5 GiB cap must not be raised to 5 GB by changing one constant. Use object-storage staging, timestamped segmentation, overlap, global offset mapping and merged analysis, while keeping deterministic extraction independent of a generative model.

## 7. Candidate public evaluation datasets

| Dataset | Documented scope | Reuse caution |
|---|---|---|
| UCF101 | 13,320 videos across 101 action categories | Respect source-group split and official usage terms. https://www.crcv.ucf.edu/research/data-sets/ucf101/ |
| AVA / AVA-Kinetics | 80 atomic action labels over movie clips; associated active-speaker research | Review access and redistribution terms; original footage may be copyrighted. https://research.google.com/ava/ |
| DFDC | Meta describes 124,000 videos in the full deepfake dataset | AWS access and dataset terms apply; test unseen sources. https://ai.meta.com/datasets/dfdc/ |
| Mozilla Common Voice | Multilingual speech datasets | Current distribution via Mozilla Data Collective; verify dataset version, CC0 terms and speaker privacy rules. https://common-voice.github.io/common-voice-docs/en/datasets/ |
| FSD50K | 51,197 clips, more than 100 hours, 200 sound-event labels | Clip-level CC licences vary, including non-commercial terms; check each item. https://fsannotator.upf.edu/fsd/release/FSD50K/ |

Public access is not the same as permission for commercial training or redistribution. Record source/version/licence/attribution/consent; prefer evaluation data and user-owned or consented samples. Do not scrape or republish social-platform footage without rights.

## 8. Licence checklist

- FFmpeg: LGPL 2.1+ by default; optional GPL components change obligations. https://ffmpeg.org/legal.html
- MediaInfoLib: BSD 2-Clause. https://github.com/MediaArea/MediaInfoLib/blob/master/LICENSE
- OpenCV >=4.5: Apache-2.0; earlier versions BSD-3. https://opencv.org/license/
- PySceneDetect: BSD-3. https://github.com/Breakthrough/PySceneDetect
- Whisper: MIT. https://github.com/openai/whisper/blob/main/LICENSE
- Tesseract: Apache-2.0. https://github.com/tesseract-ocr/tesseract/blob/main/LICENSE

Create an SBOM; capture exact binary versions/build flags, each model card, weights licence and all dependency licences. Review codec patents and applicable jurisdictions separately.

## 9. Quality metrics

Container/codec detection, parser failure, stream inventory completeness, timestamp drift, SHA-256 transfer match, ASR WER/timestamp error, diarization error, OCR CER/box quality, scene boundary precision/recall, sound-event precision/recall, deepfake false-positive/negative rates on unseen sources, latency, resource use and cost per media hour. Avoid creator/source leakage across train/test sets.
