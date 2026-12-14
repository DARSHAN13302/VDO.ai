# VDO.ai Input Scale, Fast Reading and Media Restoration

Status: engineering design. Large-file, restoration and TB-scale features described here are planned, not claims about the currently deployed service.

## 1. File-size semantics

Work from actual byte counts and file structure, not the user's approximate size label.

| Input | Expected behavior |
|---|---|
| 0 bytes | Reject as empty; report that no media payload can be decoded. |
| A few KB | Inspect signature and structure; may be a short clip, media header, sidecar, segment, fragment or truncated object. |
| MB | Normal resumable upload and queued analysis. |
| GB | Direct-to-object-storage multipart/resumable upload, streaming hash, durable worker jobs and segment analysis. |
| TB | Object storage plus range reads, media indexing, job partitioning and a multi-stage distributed pipeline. Not an ordinary browser-to-LLM upload. |
| Corrupted / incomplete | Preserve exactly what arrived, report recoverable tracks/ranges and stop at parser/decoder limitations. |

A byte is eight bits. "KB, MB, GB or TB" describes storage capacity, not how much semantic information a video contains. Duration, bitrate, stream count, codecs, frame rate and compression ratio all affect processing cost.

## 2. Fast reading must be layered

"Fast" should mean the user receives an early, honest result—not that the system pretends to have examined every frame instantly.

### Stage A: upload preflight
- Validate authenticated ownership, declared size and allowed upload policy.
- Use magic bytes/container sniffing; do not trust the filename or MIME type alone.
- Create an asset ID and resumable upload session.
- Upload directly to object storage using short-lived scoped credentials.
- Stream checksums; verify the final object and preserve the original as immutable.
- Quarantine untrusted media for isolated parsing.

### Stage B: fast structural scan
- Read only required header/index regions where the format permits it.
- Identify container and candidate streams.
- Inventory codec, dimensions, time base, stream duration, chapters, subtitle/data/attachment tracks, tags and parse warnings.
- Record whether the file is seekable/indexed, fragmented, truncated or requires a deeper scan.
- Do not assume a short metadata probe has validated every packet or decoded every frame.

### Stage C: coarse media map
- Build a timestamp-to-byte/keyframe index when technically possible.
- Extract sparse preview frames and low-cost audio/transcript/OCR samples.
- Mark time ranges that were sampled, fully decoded, failed or not yet processed.
- Return early findings with a coverage label such as "sampled preview", never "full review".

### Stage D: targeted deep retrieval
- Search the transcript, OCR and scene/event indexes.
- Seek to the relevant time range and decode the required GOP/frames/audio with adequate pre-roll.
- Preserve exact original timestamps and stream identifiers.
- Return answer plus frame/audio/metadata evidence references.

### Stage E: complete/deep review
- Queue all relevant streams/time ranges.
- Process with bounded memory and temporary disk.
- Store checkpoints; retry failed segments only.
- Merge outputs into the global timeline and flag gaps, duplicate overlaps and clock discrepancies.
- Report completion coverage and every processing failure.

FFmpeg supports time-based seeking and documents the difference between accurate seeking and timestamp seeking. Container layout, keyframe placement and start-time offsets affect how precise/fast a seek can be. https://ffmpeg.org/ffmpeg.html

## 3. Large upload and storage design

Recommended data path:

```text
Browser / desktop edge client
       |
       | create upload session (authenticated API)
       v
Short-lived multipart/resumable credentials
       |
       | direct part upload + retry + part checksum
       v
Object storage (immutable original)
       |
       | completion event
       v
Metadata database + durable queue
       |
       +--> quick preflight worker
       +--> indexing / keyframe worker
       +--> audio / transcript worker
       +--> visual / OCR worker
       +--> specialist sidecar adapters
       |
       v
Evidence graph + report merge service
```

### Part sizing

Choose part size based on total object size and provider limits, ensuring the number of parts remains comfortably under the provider maximum. A useful calculation is:

`part_size >= ceil(object_size / target_part_count)`

Then round upward to the service's required alignment and check its minimum/maximum part sizes. A target part count around 4,000–8,000 leaves room below a 10,000-part service cap. Keep concurrency bounded; for example, four 64 MiB in-flight buffers already consume roughly 256 MiB before application overhead.

Current provider examples (check quotas before deployment):
- Google Cloud Storage: maximum object size 5 TiB; resumable uploads are recommended for large files because interrupted transfers can resume. https://cloud.google.com/storage/quotas and https://cloud.google.com/storage/docs/resumable-uploads
- Amazon S3 multipart upload: maximum object size 48.8 TiB, up to 10,000 parts, and each non-final part must be at least 5 MiB; multipart upload is recommended for larger files. https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html

These are examples of storage limits, not VDO.ai processing guarantees. For inputs larger than a provider's single-object maximum, store a package of multiple objects with a signed manifest containing order, byte ranges, hashes and global media offsets.

## 4. Media segmentation and parallel analysis

Do not split an encoded video at arbitrary byte offsets and treat each piece as independently decodable. A segment can begin in the middle of a compressed GOP and lack required reference frames, codec configuration or container indexes.

Use one of:
- container-aware time ranges and FFmpeg seeking with decode pre-roll;
- a deterministic remux/segment operation that preserves source timestamps and records its transformation;
- stream-aware packet ranges with the required codec initialization data.

Each segment record must contain source asset hash, source stream, global start/end, source byte range when known, local segment timestamps, keyframe/pre-roll context, output hash, worker ID and tool version. Overlap adjacent analysis windows to avoid missing events at boundaries, then deduplicate by evidence/time identity rather than deleting original observations.

Parallelize by independent assets, streams, audio windows, shot/time windows and specialist tasks. Avoid launching a huge number of simultaneous decoders; throttle by CPU/GPU, I/O throughput, memory and tenant budget.

## 5. Quality diagnosis and enhancement pipeline

First label the defect; do not apply every filter blindly.

| Defect | Candidate processing | Risk / caveat |
|---|---|---|
| Low resolution | Upscale for viewing; optional learned super-resolution | New fine details may be synthesized |
| Motion blur | Mild deconvolution/deblur experiments | Can create ringing or false edges |
| Defocus | Sharpening/deconvolution | Lost focus detail may not be recoverable |
| Sensor noise | Spatial/temporal denoise | Small objects/text can disappear |
| Compression blocks | Deblocking | Can smooth or erase edges |
| Interlacing | Deinterlace with field order validation | Wrong field order can create motion artifacts |
| Flicker | Temporal deflicker | Can alter real brightness changes |
| Low light | Exposure/gamma/denoise variants | Highlight/shadow detail may not exist |
| Camera shake | Stabilization | Crops/repositions view; changes geometry |
| Poor colour | Colour balance and legal-range checks | Must preserve original colour metadata |
| Low/uneven audio | Loudness normalization and channel balancing | Does not recover clipped or missing signal |
| Hiss / steady noise | Noise reduction | Can remove speech consonants or transient cues |
| Wind / hum | High-pass/notch/denoise preview | May remove useful low-frequency sounds |
| Echo / reverberation | Speech enhancement/de-reverb | Can create speech artifacts |

FFmpeg documents filters for denoising, deblocking, deflicker, deinterlacing and audio processing. Select filters by diagnosis and validate against the source. https://ffmpeg.org/ffmpeg-filters.html

### Required derivative workflow
1. Keep the original unchanged and immutable.
2. Generate a diagnostic report before enhancement.
3. Create an explicitly named working copy.
4. Apply a recorded sequence of filters/AI model operations.
5. Save parameters, versions, timestamps and hashes.
6. Compare original and derivative side by side.
7. Mark learned/generative enhancements as synthetic_visualization.
8. Do not use synthetic details as proof of identity, text, measurements or forensic conclusions.

For forensic work, keep a non-generative technical derivative separate from any AI-restored presentation copy. The SWGDE best-practice document recommends documenting processing on working copies and maintaining enough information for another qualified analyst to reproduce and evaluate the operation.

## 6. Audio enhancement and evidence

Preserve the original audio track and create a separate enhanced track. Record channels, sample rate, codec, start offset and sync relation to video. Offer:
- channel isolation where channels are separately recorded;
- normalization and gain;
- high-pass/low-pass/notch filtering;
- stationary-noise reduction;
- speech enhancement as an optional derivative;
- transcript comparison between original and enhanced tracks.

Never silently replace the source transcript with an enhanced-track transcript. Keep both and flag words where the two outputs disagree.

## 7. Quality and evaluation

Use separate measures for separate tasks:
- Upload correctness: part checksums, final object checksum, retry correctness.
- Media readability: parser success, stream extraction and decoder errors.
- Timing: timestamp error and synchronization uncertainty.
- Speech: word error rate on validated transcripts.
- OCR: character/word error on labelled frame samples.
- Retrieval: precision/recall at timestamp ranges.
- Enhancement: PSNR/SSIM/VMAF only where a valid reference exists; use human review and task-specific testing as well.
- Reliability: retry rate, corrupt-segment rate, memory peak, runtime and cost per input minute/TiB.

No single quality score establishes forensic accuracy.

## 8. Encryption and authorized decryption

- First identify whether data is merely encoded/compressed, protected by a media DRM system or encrypted at the file/stream layer.
- If it is encrypted, request an authorized key through a protected key-management workflow.
- Never persist raw keys in logs, reports, analytics or browser state.
- Perform decryption inside an authorized isolated worker; output is a new derived artifact with a separate hash and audit record.
- If no key or authorization is available, report the content as protected/unreadable. Do not brute-force credentials or circumvent DRM.

## 9. Cost and user-facing contracts

Before a deep GB/TB job, show file size, duration, streams, planned tasks, expected storage/compute class, estimated cost when available, retention period and whether the analysis is sampled or exhaustive. Provide cancellation and deletion.

Storage and compute are billable resources; upload resumability does not make TB-scale processing free. VDO.ai should enforce per-user/tenant quotas and hard budget ceilings.

## 10. Acceptance tests

- Zero-byte file returns empty_input, does not invoke an AI model and creates no false transcript.
- Tiny valid media and tiny malformed files are distinguished by parser evidence.
- Interrupted upload resumes without silently duplicating or corrupting bytes.
- Part checksums and final object checksum are verified.
- Memory remains bounded for large-file hashing and indexing.
- A seek returns correct global timestamps on variable-frame-rate and non-zero-start media.
- Segment boundaries do not silently lose events; overlap merge is deterministic.
- Missing/corrupt sections appear in coverage report.
- Enhancement never overwrites source and every derivative has a hash and processing lineage.
- AI-restored text/faces are not presented as original evidence.
- Authorized decryption works only with approved key material; unauthorized key recovery is rejected.
