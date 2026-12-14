# VDO.ai Multi-Perspective Video Intelligence Agent

Status: architecture proposal and machine-readable perspective registry. This document is **not** a claim that these integrations are already implemented.

## 1. Product objective

VDO.ai should analyze one media asset through multiple legitimate technical and professional perspectives. It should be able to explain:

- what a person can see and hear;
- what the media container, codec and bitstream actually store;
- what a camera sensor or capture pipeline may have recorded;
- what an operating system, driver, decoder or media framework does with the stream;
- how CPU, GPU, NPU, DSP or FPGA hardware processes the decoded signal;
- what an embedded, robotic, vehicle, medical, industrial, broadcast or aerospace system can correlate with it;
- what a distributed compute cluster can process in parallel; and
- which conclusions are directly supported, inferred, unavailable or dependent on external evidence.

The product is a **multi-perspective orchestrated agent**, not a collection of independent chat personas making unsupported guesses.

## 2. Non-negotiable data distinction

The same word "video" can refer to different technical objects. VDO.ai must keep these layers separate:

1. **Original bytes** — the exact acquired file and its cryptographic hash.
2. **Container and bitstream** — tracks, packets, codec configuration, timestamps, metadata, attachments and protection markers.
3. **Decoded signal** — pixel planes/frames, audio samples and timed text reconstructed by decoders.
4. **Capture-device data** — sensor settings, calibration and telemetry, only when embedded or separately supplied.
5. **Runtime/system data** — OS, driver, decoder, hardware accelerator, memory, latency, dropped-frame and resource logs, collected only by an authorized local/edge agent.
6. **External synchronized data** — ROS bags, MCAP, MAVLink logs, CAN/vehicle logs, flight telemetry, DICOM metadata, PLC/SCADA records or other associated sources.
7. **AI-derived observations** — OCR, objects, actions, trajectories, scene summaries, sound events and other model outputs.
8. **Human/expert annotations** — reviewed labels, domain knowledge and corrections.

A missing sidecar or unconnected system is **unknown**, not zero and not proof that the data never existed. Never manufacture telemetry from pixels or treat AI annotations as original media metadata.

## 3. Perspective families

The registry in `workers/perspective_engine/registry.json` is the machine-readable starting catalogue. It defines these profiles:

### Human and media-production perspectives
- Viewer / accessibility user
- Creator, editor and cinematographer
- Video, broadcast and media engineer
- Educator and researcher

### Capture and compute hardware perspectives
- Camera sensor, optics and image-signal processor (ISP)
- Embedded device, SoC, MCU, DSP and FPGA
- Operating system, media framework, driver and decoder
- CPU, GPU, NPU and hardware video codec
- Distributed compute / HPC / supercomputer
- Display, playback and colour-management pipeline

### Connected machine and domain perspectives
- Robotics and autonomous systems
- Drone / UAV camera and flight telemetry
- Automotive / ADAS / in-vehicle sensor fusion
- Aerospace / launch / spacecraft operations
- Industrial inspection and machine monitoring
- Medical imaging and procedure video
- Broadcast, OTT and live-stream operations

### Integrity and governance perspectives
- Digital forensics and cybersecurity
- Privacy, consent, retention and redaction

A user may request one profile, a set of profiles, or an automatic comparison. Automatic mode should select only relevant perspectives. "Run all perspectives" must still skip profiles whose required evidence is missing and clearly report why.

## 4. What each hardware/software lens means

### Capture sensor and ISP
Potentially relevant data include raw Bayer or other sensor samples (only if retained), exposure, gain/ISO, frame timing, rolling/global-shutter behavior, white balance, lens information, calibration, distortion, sensor temperature and ISP transformations. A normal compressed MP4 usually does not preserve the original raw sensor samples or every camera setting.

### Embedded pipeline
Relevant stages can include sensor interface, DMA/buffer queues, memory bandwidth, clock domains, hardware encoder, thermal/power constraints and dropped-frame counters. These require device logs, driver telemetry or a supported live connector; they cannot be recovered reliably from a finished video alone.

### Operating system and media software
The agent may inspect the selected decoder, FFmpeg/GStreamer pipeline, codec support, pixel format, colour conversion, timestamps, driver versions and error logs. Local machine inspection must be opt-in and scoped.

### CPU/GPU/NPU/DSP/FPGA
The decoded media may be transformed into frame buffers, tensors, feature maps, optical-flow fields or inference metadata. The agent should distinguish the algorithm's semantic result from execution facts such as device utilization, memory use, latency and accelerator selection. Execution facts require runtime telemetry.

### Distributed compute and supercomputers
The same source can be partitioned into independently processed time ranges, streams or model tasks, then merged on a global timeline. The system should record node/job IDs, model versions, source offsets, checkpoints, retries, resource use and merge lineage. A supercomputer does not magically reveal new content; it provides more parallel compute and storage/network capacity.

### Robotics and autonomous machines
A video can be paired with time-indexed camera frames, IMU, LiDAR, odometry, localization, transforms, control state and system events. ROS 2 bags and MCAP recordings are examples of timestamped multi-topic data packages. Synchronization and coordinate frames must be preserved.

### Drones and UAVs
Where supplied, pair the video with camera identity/capabilities, stream configuration, capture status, GPS/attitude/flight telemetry and time references. MAVLink Camera Protocol describes camera and stream metadata; it does not imply every camera field is frame-synchronized. Treat UAV logs as a separate source.

### Automotive and ADAS
Pair camera recordings with supported CAN/Ethernet/vehicle logs, radar/lidar tracks, speed, steering, braking and ECU event records. This requires authorization and a format-specific adapter. Do not infer exact vehicle state from a video when the required vehicle log is absent.

### Aerospace, launch and spacecraft
Treat onboard imagery and vehicle telemetry as separately sourced but potentially time-correlated evidence. Flight variables such as altitude, velocity, acceleration, orientation, stage/state events and ground position must come from an identified telemetry source or a validated measurement method—not from a generic video description. Rocket/spacecraft interfaces are mission-specific; do not assume a drone protocol applies.

### Medical, industrial and broadcast systems
Support specialist adapters for medical real-time video and associated medical metadata; thermal/radiometric streams and calibration; industrial cameras and PLC/SCADA records; and broadcast/OTT manifests, timecodes, captions and cue signalling. These are optional domain modules with their own validation and access controls.

## 5. Architecture

```text
                  User / API / Local Edge Connector
                                |
                   Consent + Source Authorization
                                |
               Immutable Original + SHA-256 Manifest
                                |
         +----------------------+----------------------+
         |                      |                      |
   Media parsers          Sidecar adapters        Runtime adapters
 FFprobe/MediaInfo       ROS/MCAP/MAVLink        OS/driver/GPU/FPGA
 container/codec         CAN/GPX/CSV/DICOM       memory/latency/logs
         |                      |                      |
         +----------------------+----------------------+
                                |
                 Canonical Asset + Clock Registry
                                |
            Decode: frames / audio / subtitles / data
                                |
             OCR / ASR / CV / sound / event analysis
                                |
                 Timestamped Evidence Graph
                                |
                  Perspective Planner/Router
                                |
          +---------------------+---------------------+
          |                     |                     |
      Human/media           Hardware/software      Domain/system
      perspective packs     perspective packs      perspective packs
          |                     |                     |
          +---------------------+---------------------+
                                |
                 Evidence validation + conflict check
                                |
            Concise answers / comparisons / reports / API
                                |
               Privacy, audit, retention and review
```

The planner selects specialist tools from an allowlisted registry. The language model may plan and synthesize results, but deterministic parsers and domain adapters should produce the underlying measurements. The model must not invent a result for a tool that did not run.

## 6. Canonical timeline and evidence record

Every source has its own clock. Examples include container PTS/DTS, timecode, UTC/NTP, device uptime, ROS message time and flight-computer time. VDO.ai must preserve the source clock and any estimated mapping to the master timeline, including uncertainty.

Minimum evidence fields:

- asset ID and original SHA-256;
- source type: embedded, decoded, runtime, sidecar, external, AI-derived or human-reviewed;
- source file/device/system and stream/topic/channel ID;
- native timestamp, clock domain, normalized timestamp and synchronization uncertainty;
- time interval and frame/sample/message index;
- observation or measurement, units and coordinate frame where applicable;
- extractor/model/tool name and version;
- parameters, processing lineage and derived-artifact hash;
- confidence or measurement uncertainty where meaningful;
- privacy classification, authorization basis and review status.

Do not use an AI confidence score as a substitute for physical measurement uncertainty.

## 7. Perspective output contract

Every perspective report should contain:

1. Perspective name and question being answered.
2. Sources actually inspected.
3. Findings with units and timestamps.
4. Evidence links to frames, audio, packets, logs or metadata fields.
5. Method/tool/model version.
6. Missing prerequisites and unsupported fields.
7. Confidence/uncertainty and known limitations.
8. Conflicts with other perspectives.
9. Suggested human review, if needed.

Use status values such as `observed`, `measured`, `derived`, `inferred`, `not_supplied`, `not_supported`, `unreadable`, `unsynchronized` and `inconclusive`.

## 8. Example: one rocket-launch clip

**Input A — video only:** VDO.ai can inspect file structure, decode frames/audio, identify visible launch events, OCR legible overlays, estimate visual event times and describe uncertainty. It cannot claim true flight-computer altitude, acceleration, engine pressure, stage status or vehicle attitude solely because those values would be useful.

**Input B — video + time-indexed telemetry + clock description:** The aerospace profile can align supported telemetry samples with relevant video intervals, plot measured values, identify event correlations and show the synchronization error. Every plotted value must link to the telemetry source and unit.

**Input C — video + telemetry + onboard system logs:** The embedded-system profile can additionally examine camera state, stream status, timestamps, dropped-frame indicators, storage and software/firmware logs—only for fields actually supplied.

## 9. Security and safety boundaries

- Treat media, subtitles, manifests, telemetry and metadata as untrusted input.
- Parse in isolated workers with CPU, memory, time, disk and process limits.
- Do not execute scripts, macros or embedded attachments found in media.
- Do not bypass DRM, crack passwords or decrypt without a valid authorized key.
- Do not convert a face detection into identity recognition by default.
- Do not use the agent to plan attacks, evade monitoring or conceal harmful activity.
- Require explicit permission before accessing local devices, connected systems, external services or sensitive sidecar data.
- Keep immutable originals; all transformations produce separately hashed derived artifacts.
- Maintain tenant isolation, retention controls, audit logs and human review for consequential findings.

## 10. Implementation roadmap

### Phase 1 — perspective planner foundation
- Publish the profile registry.
- Add request classification and explicit profile selection.
- Generate a plan containing required/available/missing evidence.
- Make the current FFprobe inventory worker one deterministic tool.
- Add output status and evidence-lineage contracts.

### Phase 2 — core media perspectives
- Add frame/audio/subtitle extraction, OCR, ASR, scene indexing and timestamp retrieval.
- Implement viewer, creator, media-engineer, forensic and accessibility profiles using only available evidence.

### Phase 3 — local hardware/runtime perspective
- Build an opt-in edge collector for OS, decoder, driver, CPU/GPU/accelerator and pipeline metrics.
- Record precisely which hardware path was used and which measurements were unavailable.

### Phase 4 — connected-systems adapters
- Start with ROS 2 bag/MCAP and drone sidecars.
- Add automotive, industrial, medical and aerospace connectors only after defining schemas, time synchronization and test corpora.

### Phase 5 — distributed analysis
- Queue and partition large media and synchronized sidecars.
- Add checkpoint/retry, merge, clock alignment, cost controls and provenance of worker outputs.
- Benchmark on a multi-node environment before describing it as HPC/supercomputer capable.

## 11. Acceptance criteria

- The same source can produce separate, clearly labelled perspective reports.
- A perspective is not marked complete when its required data is missing.
- Every measurement/claim can be traced to a source and time range.
- The system never fabricates runtime, sensor or telemetry data.
- Clock offset and synchronization uncertainty are visible.
- Conflicting sources remain visible rather than silently merged.
- A hardware-specific report states whether it used actual runtime logs or only inferred information.
- Cross-tenant access, malicious media, parser timeouts, oversized files and deletion are tested.
- Every adapter has representative real-world test samples and documented unsupported cases.

## 12. Reference implementations and standards to evaluate

- ROS 2 rosbag2: https://github.com/ros2/rosbag2
- MAVLink Camera Protocol: https://mavlink.io/en/services/camera.html
- DICOM Real-Time Video: https://dicom.nema.org/medical/dicom/current/output/chtml/part22/chapter_6.html
- FFmpeg hardware acceleration: https://ffmpeg.org/ffmpeg.html
- NVIDIA DeepStream frame metadata: https://docs.nvidia.com/metropolis/deepstream/dev-guide/sdk-api/struct__NvDsFrameMeta.html
- Intel FPGA Video and Vision Processing IP guide: https://www.intel.com/programmable/technical-pdfs/683329.pdf
- NIST CCTV Digital Video Export Profile: https://nvlpubs.nist.gov/nistpubs/ir/2019/NIST.IR.8161r1.pdf

These references show examples of domain-specific data and processing. They do not make all such data available in an ordinary MP4 file.


## 13. Human comprehension modes — not assumptions about a person's worth or identity

A video may be interpreted and explained for people with different levels of familiarity with language, education, social context, media production and technical subject matter. These are **user-selected presentation modes**, not classifications inferred from a person's face, voice, accent, appearance, nationality, disability, occupation or the content of a video.

The following modes should be offered:

- **Plain-language / low-jargon:** short sentences, everyday words, concrete examples, optional spoken output and no assumption that the reader knows specialist vocabulary.
- **Everyday practical context:** explain what the visible or audible information could mean in ordinary daily activities. Do not infer the user's income, occupation, education or lifestyle.
- **Introductory reader:** explain basic concepts and define terms without being condescending.
- **General reader:** provide a normal literate explanation with essential context.
- **Informed reader:** connect concepts, explain caveats and distinguish related technical ideas.
- **Expert / specialist:** use precise terminology, units, model assumptions, equations or standards when relevant.
- **Digital-media literate:** explain file/container structure, editing, codecs, media manipulation and digital provenance.
- **Data-visualization literate:** inspect chart type, axes, scales, legends, units, encodings, labels, uncertainty, missing data, misleading scales and source tables visible in the video.
- **Critical evidence reviewer:** separate direct observation, transcription, interpretation, inference, external context and unsupported assumptions.
- **Creator / production reviewer:** explain framing, sequencing, editing, narrative, graphics, audio mix and production choices without claiming to know the creator's education or intent.

The user can choose more than one mode, such as "plain language + everyday examples" or "expert + data-visualization review". The same evidence must remain unchanged; only the explanation and analytical questions differ. The system must not assume that a person who is illiterate lacks intelligence, practical knowledge, judgment or expertise. Literacy, education and technical expertise are different dimensions.

## 14. Creator context, viewer context and threat modeling

The system should distinguish:
- **Creator context:** information voluntarily supplied about the purpose, production process, audience or source system. Do not infer a creator's literacy, nationality, criminal history or intention from the media alone.
- **Viewer context:** a user-selected language, detail level, domain or accessibility requirement. Do not profile the viewer.
- **Content risk review:** inspect the media or associated data for policy-defined safety, privacy, fraud, exploitation or security concerns.
- **Defensive adversarial review:** model broad abuse cases to identify how a product or workflow could be misused, then recommend controls, detection, reporting, access restrictions and recovery.
- **Authorized cryptographic review:** identify supported encryption/protection formats and process data only with a valid key and permission. Never crack passwords, bypass DRM, intercept private communications or provide covert-message tradecraft.

A criminal record is external legal information and is not a technical property of a video. A person with no known case or conviction cannot therefore be labelled harmless or malicious from that absence. Equally, a face, nationality, religion, language, social class or accent must never be used to label someone a terrorist, extremist, criminal or attacker. VDO.ai should assess observable content and authenticated, lawfully supplied records—not make a criminality prediction about people.

The system may examine an artifact from a **defender's threat perspective**, but should not simulate operational criminal planning, terrorist operations, clandestine communications, surveillance evasion, unauthorized access or concealment of harmful activity. Outputs must be limited to high-level risk indicators, protective interpretation and mitigations.

## 15. File sizes, damaged inputs and processing guarantees

The supported intake unit is bytes, not a marketing label such as "KB video" or "TB video":

- **Zero bytes:** report an empty object. There are no media frames or audio samples to decode.
- **Very small files:** inspect signatures and structure; they may be valid short clips, headers, fragments, sidecars or truncated downloads.
- **MB/GB files:** use streaming upload, disk-backed parsers and queued analysis. Do not load the whole source into application memory.
- **TB-scale files:** use direct multipart/resumable object-storage uploads, object checksums, range reads, indexed segments, durable workers and resumable jobs. Object-size limits are provider-specific; for example, Google Cloud Storage currently documents a 5 TiB maximum object size and Amazon S3 documents 48.8 TiB for a multipart-uploaded object. These are storage limits, not promises that the VDO.ai model or worker pipeline can analyse one object of that size. See https://cloud.google.com/storage/quotas and https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html.
- **Files larger than one provider object limit:** split into a documented package of parts or segments and retain a manifest mapping every part to its global byte and media-time offsets.

Fast processing must have explicit levels:
1. **Quick preflight:** file size, signature, container/stream discovery and basic health checks.
2. **Coarse index:** duration, keyframes or scene samples, transcript/OCR previews and coverage indicators.
3. **Targeted retrieval:** decode and analyse only candidate ranges requested by the user.
4. **Deep full-media analysis:** process all relevant streams and time intervals in background workers. This is slower and may be expensive; do not describe a sparse sample as exhaustive forensic review.

Upload and analysis are separate. A service accepting a large object does not mean an AI provider accepts that object as one inference input. VDO.ai must segment model inputs to the provider's limits and merge results using deterministic global offsets. Use checksums per upload part and per derived artifact, retry only failed parts/jobs, apply quotas and show estimated work/cost before deep processing.

## 16. Low-quality media, clarification and enhancement

VDO.ai should first diagnose the problem and ask whether the user wants an original-quality analysis, a clearer viewing copy or both. Supported processing can include:
- rotate/orient, deinterlace and correct display aspect ratio;
- decode and remux without re-encoding when appropriate;
- carefully chosen brightness, contrast, gamma and colour corrections;
- denoising, deblocking, deflicker and stabilization;
- resampling or upscaling for display;
- audio normalization, channel selection, filtering and noise reduction;
- extraction of separate frame/audio derivatives for focused inspection.

All enhancement must operate on a working copy. Preserve the original bytes, hash the original and each derivative, record filters, model/version, settings, order, time offsets and output hashes, and show before/after comparison. SWGDE's 2025-12-10 Best Practices for Digital Forensic Video Analysis recommends working-copy processing, documentation sufficient for reproducibility and evaluation, preserving source characteristics and documenting discrepancies: https://www.swgde.org/wp-content/uploads/2025/12/2025-12-10-Best-Practices-for-Digital-Forensic-Video-Analysis-18-V-001-2.0.pdf.

**Critical distinction:** enhancement can make captured information easier to inspect, but it cannot guarantee recovery of details that were never captured. AI super-resolution, deblurring and generative restoration may synthesize plausible details. Such outputs must be marked as synthetic/illustrative and must not be used as the sole basis for identity, measurement or forensic conclusions. The original and non-generative technical derivatives remain available for comparison.

Where a genuine reference is available, VDO.ai can use objective/perceptual quality measures such as PSNR, SSIM or VMAF as supporting comparisons, not as proof that the enhanced image is factually accurate. Netflix's VMAF project documents perceptual quality evaluation and, as of 2026, an HDR VMAF model: https://github.com/Netflix/vmaf.

## 17. Communication, encryption and message interpretation

VDO.ai may:
- extract and compare visible text, subtitles, closed captions, QR/barcodes and spoken messages;
- identify whether supported tracks or payloads are encrypted/protected or unreadable;
- parse supported message schemas and metadata;
- decrypt supported content only when the user has authority and supplies the proper key through a protected key-handling workflow;
- record algorithm/format, key identifier (not the secret key), authorization context, tool version, output hash and transformation history.

VDO.ai must not:
- brute-force or guess credentials;
- bypass DRM or access controls;
- intercept or decrypt third-party private communications without authorization;
- give instructions for covert communications, concealing harmful payloads or evading detection.

An encrypted stream with no authorized key should be reported as present-but-unreadable or protected, not silently guessed at or described as decoded. A steganography indicator is not proof that a hidden message exists, and detection does not guarantee recovery.
