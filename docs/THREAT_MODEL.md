# VDO.ai Threat Model

## Assets

Original media, derived clips/frames/audio, transcripts, metadata, embedded attachments, C2PA manifests, hashes, prompts, analysis outputs, authorized encryption keys and account/job ownership records.

## Trust boundaries

1. Browser/device and local previews.
2. Authenticated upload service and short-lived upload grants.
3. Object storage containing original and derived artifacts.
4. Sandboxed worker parsing/decoding/OCR/ASR.
5. External AI providers receiving selected media or text.
6. Database, evidence API, audit trail and exports.

## Threats and mitigations

| Threat | Example | Required control |
|---|---|---|
| Cross-account access | Guessing an asset/job ID | Ownership check on every read/write/delete and negative tests |
| Resource exhaustion | Multi-GB input or decompression bomb | Streaming limits, quotas and CPU/RAM/disk/time bounds |
| Parser compromise | Malformed container exploits decoder | Unprivileged sandbox, pinned patched binaries, no network |
| SSRF | Playlist metadata targets internal services | No arbitrary URL fetch; egress and destination allowlists |
| Embedded-file abuse | MKV attachment contains a script or executable | Extract as inert data; quarantine; never auto-open or run |
| Credential exposure | API key or signed URL leak | Backend-only secrets, short-lived scoped access, redacted logs |
| DRM circumvention | Defeating a streaming licence | Report protection signals; require authorized key or clear file |
| Evidence tampering | Original changed after analysis | Immutable original, hash verification and append-only events |
| AI hallucination | Invented speaker, timestamp or metadata | Evidence links, uncertainty, source references and human review |
| Deepfake false positive | Compression artefact mislabelled as manipulation | Calibrated models; multiple signals; no binary truth claim |
| Data leakage | Sensitive media sent to vendor | Explicit notice/consent, data minimization and retention controls |
| Supply-chain compromise | Compromised parser or model package | Pinned versions, SBOM, signature/checksum validation |

## Current coverage

The MVP has account-bound asset records, owner checks, server-proxied Gemini chunks, bounded provider requests and approved YouTube host restrictions. Parser sandbox, object-storage staging, integrity manifest, C2PA validator, hidden-payload scanner, DRM signalling report and independent penetration test are not deployed.

## Evidence principles

Preserve the original; hash before and after transfer; keep tool/version logs; store derived artifacts as children of the original; retain global timestamps; distinguish parser output from AI interpretation; record failures; never present a model inference as laboratory-grade forensic proof.
