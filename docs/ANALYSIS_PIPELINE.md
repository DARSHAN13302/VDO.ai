# VDO.ai End-to-End Analysis Pipeline

## Output

A searchable, timestamp-linked evidence package connecting original bytes, file structure, scenes, speech, sound events, visible text, provenance and AI explanations. Each derived statement needs a source segment, method and tool lineage.

## Processing stages

1. Create account-bound asset record with size, declared type, consent and retention preference.
2. Upload original using resumable/multipart storage; do not buffer the whole file in a short serverless handler.
3. Compute streaming SHA-256 and verify stored bytes; preserve immutable original.
4. Sniff signatures and inspect with FFprobe/MediaInfo; reject malformed files safely.
5. Quarantine and preflight with parser timeout/resource limits, malware scanning where configured, stream-count and decompression-bomb guards.
6. Inventory all streams, codecs, time bases, chapters, tags, subtitles, attachments, metadata, protection markers and warnings.
7. Plan timestamped segments and durable worker jobs.
8. Extract frames, audio, embedded subtitle text and metadata deterministically.
9. Run specialist ASR, diarization, sound-event, OCR, scene/action and targeted multimodal models.
10. Align outputs against one global media clock and deduplicate overlap; store tool version and confidence.
11. Validate C2PA provenance where supported; distinguish valid, invalid, absent and unknown.
12. Generate technical metadata, transcript, scene/event timeline, OCR, warnings, hashes, provenance and limitations report.
13. Provide scoped agent Q&A over the evidence index.
14. Export JSON/CSV/SRT/VTT/PDF and honor retention/deletion requests.

## >5 GB design

- Backend creates short-lived scoped multipart upload credentials.
- Browser transfers parts directly to object storage with checksums.
- Storage completion event creates a durable queue job.
- Independent worker streams media into a sandboxed FFmpeg/FFprobe pipeline.
- Original remains immutable; derived clips/proxies record source timestamp offsets.
- AI inputs remain below provider per-file limits (current Gemini GCS video limit is just below 2 GiB); chunks have overlap and deterministic global offsets.
- Each segment saves independent result/checkpoint. Retry only failed segments. A merge worker builds the unified timeline.
- Add cancellation, lifecycle cleanup, quotas, audit logs and spend alerts.

This requires a bucket, service identity, queue, independent worker deployment, billing alerts and secrets. None is currently configured in the MVP; >5 GB is not yet supported.

## Evidence record

```json
{
  "asset": {
    "asset_id": "opaque-id",
    "original_name": "recording.mp4",
    "size_bytes": 0,
    "sha256": "hex-digest",
    "detected_container": "isobmff",
    "received_at": "ISO-8601"
  },
  "streams": [],
  "chapters": [],
  "subtitles": [],
  "attachments": [],
  "segments": [],
  "timeline": [],
  "transcript": [],
  "ocr": [],
  "sound_events": [],
  "visual_events": [],
  "provenance": {"c2pa_status": "not_checked", "encryption_status": "not_checked"},
  "tool_runs": [],
  "warnings": [],
  "derived_artifacts": []
}
```

Every event includes global start/end, source stream, tool/method version, confidence where appropriate and a link to original/derived evidence.

## Agent tools

Use an allowlisted registry only: list_streams, get_metadata, list_scenes, get_frame, search_transcript, get_transcript, search_ocr, list_sound_events, inspect_provenance, compare_assets and export_report. Every call checks ownership. Reprocessing, deletion, sharing, external upload and any key use require explicit approval. Record actor, arguments, result, model/tool version, idempotency key and timestamp.

## Delivery phases

- **A — Brand + evidence-aware UX:** identity, truthful capability statements, task prompts and documentation.
- **B — Metadata core:** FFprobe/MediaInfo, SHA-256, container/codec, tracks, subtitles, chapters and attachments.
- **C — Multimodal timeline:** scene detection, frames, Whisper ASR, diarization, OCR, sound events and exports.
- **D — Large-file pipeline:** multipart storage, queue, sandbox workers, segmentation and multi-part AI jobs.
- **E — Forensics/provenance:** C2PA, protection metadata, anomaly scanning, controlled hidden-payload experiments and calibrated manipulation indicators.
- **F — Agent/enterprise:** roles, approvals, audits, quotas, retention, reliability and independent security verification.

No phase is done until unit/integration/fuzz tests, real representative files, cross-account negative tests, resource exhaustion tests and limitation documentation pass.
