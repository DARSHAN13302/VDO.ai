# VDO.ai Security Policy

## Objectives

Protect original media and analysis records, prevent cross-account access, isolate hostile media parsers, keep credentials server-side and report evidence without overstating certainty.

## Controls in the current MVP

- Gemini credentials are read only by backend code through encrypted AppDeploy secrets.
- Full-media upload and analysis endpoints require authentication.
- Uploads receive random asset IDs and account-bound metadata records.
- Provider file identity is checked against the stored upload marker, MIME type and declared size.
- File status, analysis creation, interaction polling and deletion use the account-owned asset record.
- Follow-up interaction IDs must match the last interaction stored for the asset.
- URL intake restricts provider fetching to approved public YouTube hostnames.
- Upload and analysis limits are checked server-side.
- Provider calls use timeouts and bounded retries.
- Browser uploads use ordered chunks sent to authenticated VDO.ai endpoints; the Gemini key and temporary upload URL remain server-side.
- Sampled-frame fallback is labelled as sampled rather than continuous video analysis.

## Not implemented yet

- Production-deployed, isolated FFmpeg/FFprobe worker or malware quarantine pipeline. A local CLI starter is present in `workers/media_forensics`; it is not connected to the hosted upload pipeline.
- SHA-256 evidence manifests and post-upload hash verification.
- C2PA signature/manifest validation.
- Embedded attachment extraction, general file carving or steganography checks.
- Encryption/DRM signalling report or authorized-key decryption workflow.
- Multipart object storage above the current 1.5 GiB app cap.
- Job queue, worker autoscaling, per-tenant storage quotas and lifecycle cleanup for large media.
- Formal CSP/security-header review, SBOM/dependency scanning, SAST/DAST and independent penetration testing.
- App-owned Terms of Service and Privacy Policy.

## Mandatory media-worker safeguards

- Treat each upload as hostile, regardless of extension or declared MIME.
- Validate file signatures and parser output; filenames are untrusted.
- Run parsers in unprivileged, resource-limited containers with no network by default.
- Never execute embedded attachments, subtitle scripts, playlists or extracted files.
- Do not fetch arbitrary external URLs from metadata or playlists; prevent SSRF and local-network access.
- Preserve the original and work on derived copies.
- Store user-authorized encryption keys in short-lived access-controlled handling; never log them.
- Do not attempt DRM bypass or unauthorized decryption.
- Do not use media for model training without separate opt-in and an explicit retention policy.
- Record timestamps, tool/model versions, parser errors, hashes and transformations for reproducibility.

## Engineering targets

OWASP ASVS 5.0.0, OWASP API Security Top 10 (2023), NIST SP 800-218 SSDF, WCAG 2.2 AA and C2PA specifications where applicable. These are targets, not certifications or compliance claims.

Do not include API keys, access tokens, session cookies, signed upload URLs, private media URLs or encryption keys in public issues.
