# Security Policy and Threat Model

## Security objectives

Protect user media references, prevent cross-account access, keep provider credentials server-side, reduce abuse and make AI output limitations clear.

## Implemented controls

- Gemini API key is read only by backend code through AppDeploy encrypted secrets. Secret values are never returned by readiness routes or included in application logs.
- Full-media endpoints require AppDeploy authentication.
- Each media upload or public YouTube link receives a cryptographically random asset ID and an owner-bound metadata record.
- A Gemini file is linked to that record only after its random provider display-name marker, MIME type and declared size are checked.
- File status, analysis creation, interaction polling and deletion require the same owner-bound asset record.
- Follow-up interaction IDs must match the last interaction ID stored for the owned asset.
- URL intake forwards only approved YouTube hostnames; arbitrary third-party hosts, IP literals, custom ports and unknown media domains are not fetched by the application.
- Upload and analysis limits are checked server-side.
- Provider requests have explicit timeouts and bounded retries.
- The browser sends small, ordered chunks only to authenticated VidScope endpoints. The backend forwards bytes to the Gemini resumable endpoint; the Gemini API key and temporary upload URL remain server-side.
- Upload chunks are capped at 3 MiB, checked against the owner's asset record and confirmed byte offset, and the upload URL is restricted to the official Gemini upload host/path.
- The fallback mode sends only sampled frames or a limited audio payload and is labelled as such.

## Trust boundaries and sensitive data

- Browser/device: original media file, browser object URLs and small temporary base64-encoded chunks.
- Application backend: authenticated user identity, media asset ownership records, quotas, temporary Gemini upload URL and provider API key.
- Gemini provider: uploaded media file and stored interaction context.
- App database: quota metadata, account-owned references, confirmed upload offset and temporary provider upload-session URL; original media bytes are not stored in the app database.

## Data lifecycle

- Removing a media item asks Gemini Files API to delete the provider file, then marks the account-owned asset record as deleted.
- Gemini Files API retention is temporary and provider-controlled. Interactions are stored by the provider to support background processing and multi-turn context. The app does not promise permanent media or conversation retention.
- YouTube source references are stored against the account-owned media record until removed.

## Remaining security work before a public production launch

- Verify every AppDeploy database table/record policy and cross-user negative test against the live service.
- Add provider interaction cancellation/deletion and retention cleanup for unfinished or expired assets.
- Add edge/WAF rate limiting, abuse detection, bot protection and per-IP/account throttling for anonymous general chat.
- Add a formal CSP, security-header review, dependency scanning, SBOM, secret scanning and automated SAST/DAST.
- Complete an independent penetration test against OWASP ASVS 5.0.0 and OWASP API Security Top 10.
- Publish app-owned Terms of Service and Privacy Policy before general public release.

Report security issues privately to the project owner. Do not include provider keys, session cookies, signed upload URLs, user IDs or private media URLs in bug reports.
