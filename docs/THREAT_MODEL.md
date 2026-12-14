# VidScope AI — Threat Model

| Asset | Threat | Current mitigation | Residual work |
|---|---|---|---|
| Gemini API key | Credential disclosure | Encrypted backend secret; server-only read | Secret rotation runbook and audit |
| User media | Cross-account access | Random asset ID plus owner check on media routes | Live adversarial BOLA test |
| Gemini file ID | IDOR or deletion by another user | File identity bound to one account-owned asset | Verify conditional updates under concurrency |
| Interaction ID | Cross-account polling/follow-up | Must match owner's last interaction | Provider-side cancellation and deletion |
| Public media URL | SSRF/private-network retrieval | Strict YouTube host allowlist; no arbitrary host fetch | Verify provider URL-fetch behavior |
| Upload endpoint | Resource exhaustion | Per-account and shared daily quotas; size cap | Rate limiting, budget alerts and abuse detection |
| Chat endpoint | AI spend abuse | Prompt and payload caps | Anonymous rate limiting and spend controls |
| AI responses | Hallucinated timestamps or inferred facts | Evidence-aware system prompt and visible disclaimer | Human evaluation dataset and quality metrics |
| Provider storage | Unexpected retention | Temporary provider storage; delete action | Formal retention/privacy policy and lifecycle cleanup |

## Trust boundaries

1. Device/browser to app frontend.
2. Frontend to authenticated AppDeploy backend.
3. Backend to Gemini API using the server-held key.
4. Browser directly to Gemini resumable-upload URL for binary upload.
5. App backend to AppDeploy application database for quotas and ownership metadata.

Assume browser inputs, media contents, filenames, public URLs and model outputs are untrusted. Never grant model output authority to call privileged application operations.
