# VidScope AI

VidScope AI is a responsive web application for general AI chat and question-answering over user-supplied audio and video.

## Product capabilities

- General-purpose AI chat without attaching media.
- Full-media video and audio ingestion through Google Gemini Files API.
- Video analysis uses background Interactions and a resumable status workflow.
- Audio analysis uses synchronous Interactions requests; background audio availability can vary by model route and provider rollout.
- Account-bound media records protect upload status, analysis follow-ups and deletion.
- Public YouTube watch, Shorts, Live, embed and youtu.be links.
- Limited browser-side fallback: five sampled still frames or a small audio preview. The fallback is not continuous video understanding.
- Markdown conversation export and installable PWA behavior.

## Architecture

- Frontend: React 19, TypeScript and Vite 8.
- Backend: AppDeploy serverless HTTP router and authenticated handlers.
- AI provider: Gemini API; the API key is stored only as an encrypted AppDeploy backend secret named \`GEMINI_API_KEY\`.
- App database: the existing \`media_usage\` table stores quota counters, account-owned media metadata, confirmed upload offsets and the temporary provider upload-session URL. The browser sends 3 MiB chunks to authenticated VidScope endpoints; the backend forwards bytes to Gemini. The browser never receives the Gemini API key or Gemini upload URL.

## Local development

The application source is stored in the AppDeploy source snapshot. When exported to a local workspace:

1. Install Node.js 20.19+ or 22.12+ and a package manager compatible with the lockfile.
2. Install dependencies with \`npm install\`.
3. Run \`npm run dev\`.
4. Run \`npm run build\` before creating a release.

Do not commit provider keys, access tokens, uploaded media, local environment files or generated build output.

## Operational limits

- Full-media upload cap configured in the app: 1.5 GiB per file. Gemini Files API documents a 2 GB per-file limit and 20 GB per-project storage ceiling; provider/model quotas and account limits also apply.
- Files larger than 5 GB are not supported as a single upload in this release. They require cloud-object-storage staging, media segmentation/transcoding and multi-part analysis; that pipeline is not configured in this deployment.
- Fair-use limits: 3 full-media uploads per account/day, 12 full-media analyses per account/day, 10 shared uploads/day and 40 shared analyses/day.
- Basic browser preview: up to 250 MiB for video and 2 MiB for audio.
- Only YouTube video links are accepted by URL intake. Upload other audio/video media from the device. Private/login-gated sources and Instagram/TikTok share-page extraction are not supported.
- Gemini Files API uploads are temporary and expose an expiry timestamp. Gemini Interactions storage is time-limited; this app does not provide permanent media storage.
- Free hosting does not mean unlimited free AI inference. Provider pricing, quotas and AppDeploy usage/hosting limits apply.

## Production-readiness status

This is an engineering baseline, not a certification. See [SECURITY.md](SECURITY.md) and [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) for security controls, standards targets, validation gaps and release gates. Real provider MP4/MOV/WebM/MP3/WAV tests, account-isolation tests, provider quota tests, penetration testing, accessibility testing and operational load tests must pass before a production SLA or compliance claim is made.
