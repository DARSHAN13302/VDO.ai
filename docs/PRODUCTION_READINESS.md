# Production Readiness Plan

## Standards used as engineering targets

- OWASP ASVS 5.0.0: application security verification baseline; this app has not been independently assessed or certified.
- OWASP API Security Top 10 (2023): focus on object-level authorization, authentication, unrestricted resource consumption, SSRF, misconfiguration and unsafe API consumption.
- WCAG 2.2 AA: target for keyboard operation, visible focus, labels, contrast, error handling and responsive interaction.
- NIST SP 800-218 SSDF: secure-development, review, testing, release and vulnerability-response practices.

## Release gates

### Functional
- Test MP4, MOV, WebM, MPEG, MP3, WAV, AAC and FLAC on representative desktop and mobile browsers.
- Verify authenticated server-proxied chunk upload, strict offset sequencing, provider PROCESSING/ACTIVE/FAILED states, retries and resumable failure recovery.
- Before supporting videos above 5 GB, provision cloud object storage and a segmentation/transcoding worker; test the resulting multi-part analysis workflow against provider per-file and video-duration limits.
- Verify timestamp claims against source media and clearly mark model inferences.
- Test long video and audio requests, timeout behavior and the ability to resume polling after refresh.
- Confirm supported YouTube URL handling and reject other social media or arbitrary URL hosts.

### Security and privacy
- Prove cross-account denial for file status, analysis, follow-ups and deletion.
- Test unauthenticated calls to every protected endpoint.
- Test invalid/expired asset references, random interaction IDs, replayed upload sessions and quota exhaustion.
- Verify no API key, signed upload URL or user prompt is written to error logs.
- Validate deletion and provider retention semantics with the provider.
- Complete ASVS verification and an independent penetration test before publishing a security-compliance statement.

### Reliability and operations
- Add production metrics for request latency, provider error rates, file-processing duration, queue/poll completion and quota consumption.
- Establish budget alerts and hard spend limits at the provider account.
- Add an incident runbook, backup/restore process for app metadata and a rollback procedure.
- Load test upload-session creation, concurrent media polling and chat rate limits.
- Define an availability SLO only after measured production traffic is available.

### Accessibility and usability
- Manual keyboard-only navigation and screen-reader flows.
- WCAG 2.2 AA contrast, focus visibility, labels, error identification and target-size checks.
- Mobile testing on Safari iOS, Chrome Android, Edge and Chrome desktop.
- Test zoom/reflow, reduced motion and long AI answers.

## Current release assessment

The deployed application is a functional MVP with production-oriented controls. It is not enterprise-certified or SLA-backed. Real provider end-to-end validation, independent security verification, legal documentation, load/chaos testing, observability, data-retention automation and native store packaging remain release gates.
