/**
 * Server-side evidence-aware perspective routing. Plans only; executes no analyzers.
 */
const PROFILES = Object.freeze([
  {
    "id": "viewer_accessibility",
    "name": "Viewer and accessibility",
    "family": "human_media",
    "purpose": "Explain what can be seen, heard, read and navigated in the recording.",
    "required_inputs": [
      "provider_media_content"
    ],
    "optional_inputs": [
      "decoded_audio",
      "subtitle_tracks",
      "caption_data"
    ],
    "capabilities": [
      "scene_summary",
      "plain_language_explanation",
      "timestamp_navigation",
      "caption_comparison"
    ],
    "cannot_claim": [
      "speaker identity without authorized evidence",
      "facts not visible or audible in the supplied media"
    ],
    "intent_keywords": [
      "viewer",
      "audience",
      "accessibility",
      "describe",
      "summarize",
      "summary",
      "what happens",
      "what can be seen",
      "captions"
    ]
  },
  {
    "id": "creator_editor",
    "name": "Creator, editor and cinematographer",
    "family": "human_media",
    "purpose": "Inspect shots, edits, transitions, framing, overlays, soundtrack and production structure.",
    "required_inputs": [
      "provider_video_content"
    ],
    "optional_inputs": [
      "decoded_audio",
      "container_metadata",
      "project_bundle",
      "subtitle_tracks"
    ],
    "capabilities": [
      "shot_boundary_review",
      "transition_detection",
      "overlay_inventory",
      "audio_visual_edit_review"
    ],
    "cannot_claim": [
      "exact editing history without project files or supporting provenance"
    ],
    "intent_keywords": [
      "creator",
      "editor",
      "editing",
      "cinematography",
      "shot",
      "transition",
      "cut",
      "production"
    ]
  },
  {
    "id": "video_media_engineer",
    "name": "Video and media engineer",
    "family": "media_technical",
    "purpose": "Inspect container, streams, codecs, timestamps, compression, colour and playback compatibility.",
    "required_inputs": [
      "original_media",
      "container_stream_inventory"
    ],
    "optional_inputs": [
      "container_metadata",
      "bitstream_metadata"
    ],
    "capabilities": [
      "stream_inventory",
      "codec_report",
      "timing_report",
      "colour_hdr_report",
      "decode_diagnostics"
    ],
    "cannot_claim": [
      "camera sensor facts absent from file"
    ],
    "intent_keywords": [
      "codec",
      "container",
      "bitrate",
      "frame rate",
      "fps",
      "resolution",
      "encoding",
      "decoding",
      "ffmpeg",
      "stream"
    ]
  },
  {
    "id": "camera_sensor_isp",
    "name": "Camera sensor and ISP",
    "family": "capture_hardware",
    "purpose": "Examine capture sensor settings, optics, calibration and image-signal processing evidence.",
    "required_inputs": [
      "original_media",
      "camera_capture_metadata"
    ],
    "optional_inputs": [
      "camera_metadata",
      "camera_calibration",
      "sensor_telemetry",
      "runtime_logs"
    ],
    "capabilities": [
      "capture_metadata_review",
      "calibration_review",
      "sensor_timeline_alignment",
      "isp_pipeline_review"
    ],
    "cannot_claim": [
      "raw sensor measurements if only a lossy encoded export is supplied"
    ],
    "intent_keywords": [
      "camera sensor",
      "sensor",
      "isp",
      "exposure",
      "iso",
      "shutter",
      "lens",
      "optics",
      "raw video",
      "calibration"
    ]
  },
  {
    "id": "embedded_pipeline",
    "name": "Embedded device and hardware pipeline",
    "family": "capture_hardware",
    "purpose": "Review capture/encode pipeline, buffers, DMA, device clocks, thermal and power indicators.",
    "required_inputs": [
      "original_media",
      "runtime_logs"
    ],
    "optional_inputs": [
      "camera_metadata",
      "sensor_telemetry",
      "clock_sync",
      "os_driver_info"
    ],
    "capabilities": [
      "pipeline_state_review",
      "buffer_drop_review",
      "clock_domain_review",
      "resource_constraint_review"
    ],
    "cannot_claim": [
      "runtime hardware state from the media file alone"
    ],
    "intent_keywords": [
      "embedded",
      "firmware",
      "dma",
      "buffer",
      "soc",
      "mcu",
      "fpga",
      "dsp",
      "dropped frames",
      "edge device"
    ]
  },
  {
    "id": "os_media_stack",
    "name": "Operating system, driver and media software",
    "family": "software_system",
    "purpose": "Inspect decoder, driver, framework, pixel formats, codec support and software processing logs.",
    "required_inputs": [
      "original_media",
      "os_driver_info"
    ],
    "optional_inputs": [
      "runtime_logs",
      "container_metadata"
    ],
    "capabilities": [
      "decoder_path_review",
      "driver_compatibility_review",
      "framework_diagnostics",
      "pixel_format_path_review"
    ],
    "cannot_claim": [
      "which decoder actually ran without runtime evidence"
    ],
    "intent_keywords": [
      "operating system",
      "os",
      "driver",
      "gstreamer",
      "decoder",
      "media framework",
      "pixel format"
    ]
  },
  {
    "id": "cpu_gpu_accelerator",
    "name": "CPU, GPU, NPU, DSP and FPGA",
    "family": "compute_hardware",
    "purpose": "Evaluate actual hardware acceleration, memory transfers, throughput, latency and inference execution.",
    "required_inputs": [
      "original_media",
      "runtime_logs",
      "cpu_gpu_metrics"
    ],
    "optional_inputs": [
      "accelerator_trace",
      "os_driver_info"
    ],
    "capabilities": [
      "accelerator_path_review",
      "latency_review",
      "memory_transfer_review",
      "throughput_analysis"
    ],
    "cannot_claim": [
      "GPU/NPU utilization from video pixels or metadata alone"
    ],
    "intent_keywords": [
      "cpu",
      "gpu",
      "npu",
      "dsp",
      "fpga",
      "hardware acceleration",
      "cuda",
      "gpu utilization"
    ]
  },
  {
    "id": "distributed_hpc",
    "name": "Distributed computing and supercomputer",
    "family": "compute_hardware",
    "purpose": "Analyze partitioning, parallel jobs, storage, network, scheduling, retries and result merging.",
    "required_inputs": [
      "original_media",
      "runtime_logs"
    ],
    "optional_inputs": [
      "cpu_gpu_metrics",
      "accelerator_trace",
      "clock_sync"
    ],
    "capabilities": [
      "job_lineage_review",
      "parallel_partition_plan",
      "resource_profile_review",
      "merge_consistency_review"
    ],
    "cannot_claim": [
      "supercomputer execution unless cluster job and runtime evidence is supplied"
    ],
    "intent_keywords": [
      "supercomputer",
      "hpc",
      "cluster",
      "distributed",
      "parallel processing",
      "compute nodes"
    ]
  },
  {
    "id": "robotics_autonomy",
    "name": "Robotics and autonomous systems",
    "family": "connected_system",
    "purpose": "Correlate camera frames with robot state, IMU, LiDAR, odometry, transforms and event topics.",
    "required_inputs": [
      "original_media",
      "rosbag_topics"
    ],
    "optional_inputs": [
      "mcap_topics",
      "clock_sync",
      "external_context"
    ],
    "capabilities": [
      "sensor_fusion_timeline",
      "pose_context_review",
      "topic_alignment",
      "robot_event_retrieval"
    ],
    "cannot_claim": [
      "robot position or state without the corresponding sensor/log source"
    ],
    "intent_keywords": [
      "robot",
      "robotics",
      "ros",
      "ros2",
      "rosbag",
      "lidar",
      "imu",
      "odometry"
    ]
  },
  {
    "id": "drone_uav",
    "name": "Drone and UAV camera/flight system",
    "family": "connected_system",
    "purpose": "Correlate video with camera configuration and available flight telemetry.",
    "required_inputs": [
      "original_media",
      "mavlink_log"
    ],
    "optional_inputs": [
      "sensor_telemetry",
      "flight_telemetry",
      "camera_metadata",
      "clock_sync"
    ],
    "capabilities": [
      "camera_stream_review",
      "flight_video_alignment",
      "telemetry_plotting",
      "capture_status_review"
    ],
    "cannot_claim": [
      "flight variables absent from telemetry or validated measurements"
    ],
    "intent_keywords": [
      "drone",
      "uav",
      "mavlink",
      "flight controller",
      "drone telemetry"
    ]
  },
  {
    "id": "automotive_adas",
    "name": "Automotive and ADAS",
    "family": "connected_system",
    "purpose": "Correlate camera evidence with vehicle bus, ADAS sensors and ECU events.",
    "required_inputs": [
      "original_media",
      "can_vehicle_logs"
    ],
    "optional_inputs": [
      "radar_lidar_tracks",
      "clock_sync",
      "external_context"
    ],
    "capabilities": [
      "vehicle_event_alignment",
      "sensor_fusion_review",
      "adas_event_timeline",
      "road_scene_search"
    ],
    "cannot_claim": [
      "brake, speed or steering state without vehicle records"
    ],
    "intent_keywords": [
      "automotive",
      "vehicle",
      "adas",
      "can bus",
      "ecu",
      "dashcam",
      "braking",
      "steering"
    ]
  },
  {
    "id": "aerospace_launch",
    "name": "Aerospace, launch and spacecraft",
    "family": "connected_system",
    "purpose": "Align onboard imagery with authorized mission telemetry and system event records.",
    "required_inputs": [
      "original_media",
      "flight_telemetry",
      "clock_sync"
    ],
    "optional_inputs": [
      "runtime_logs",
      "camera_metadata",
      "external_context"
    ],
    "capabilities": [
      "flight_timeline_alignment",
      "telemetry_plotting",
      "mission_event_correlation",
      "sensor_data_review"
    ],
    "cannot_claim": [
      "altitude, velocity, acceleration, stage state or attitude from video alone"
    ],
    "intent_keywords": [
      "rocket",
      "launch vehicle",
      "spacecraft",
      "aerospace",
      "satellite",
      "flight telemetry",
      "altitude",
      "orbital"
    ]
  },
  {
    "id": "industrial_machine",
    "name": "Industrial inspection and machine monitoring",
    "family": "connected_system",
    "purpose": "Correlate inspection imagery with machine/sensor state and production events.",
    "required_inputs": [
      "original_media",
      "industrial_plc_logs"
    ],
    "optional_inputs": [
      "sensor_telemetry",
      "thermal_calibration",
      "clock_sync"
    ],
    "capabilities": [
      "machine_event_alignment",
      "inspection_review",
      "thermal_measurement_review",
      "process_timeline"
    ],
    "cannot_claim": [
      "physical temperature or machine state without calibrated source data"
    ],
    "intent_keywords": [
      "industrial",
      "plc",
      "scada",
      "factory",
      "machine monitoring",
      "thermal inspection",
      "manufacturing"
    ]
  },
  {
    "id": "medical_imaging",
    "name": "Medical imaging and procedure video",
    "family": "specialist",
    "purpose": "Inspect authorized medical video and associated medical metadata with privacy controls.",
    "required_inputs": [
      "original_media",
      "dicom_rtv_metadata"
    ],
    "optional_inputs": [
      "clock_sync",
      "human_annotations"
    ],
    "capabilities": [
      "medical_stream_inventory",
      "metadata_alignment",
      "procedure_timeline",
      "privacy_review"
    ],
    "cannot_claim": [
      "diagnosis or patient identity based on unsupported media inference"
    ],
    "intent_keywords": [
      "medical",
      "surgical",
      "surgery",
      "dicom",
      "endoscopy",
      "ultrasound",
      "patient"
    ]
  },
  {
    "id": "broadcast_ott",
    "name": "Broadcast and OTT operations",
    "family": "specialist",
    "purpose": "Review streams, manifests, representations, captions, timecodes and broadcast signalling.",
    "required_inputs": [
      "original_media",
      "broadcast_manifest"
    ],
    "optional_inputs": [
      "stream_segments",
      "caption_data",
      "clock_sync"
    ],
    "capabilities": [
      "manifest_inspection",
      "segment_gap_review",
      "rendition_comparison",
      "cue_timeline"
    ],
    "cannot_claim": [
      "manifest or cue data not supplied with the media"
    ],
    "intent_keywords": [
      "broadcast",
      "television",
      "ott",
      "hls",
      "mpeg-dash",
      "scte",
      "live stream",
      "streaming manifest"
    ]
  },
  {
    "id": "forensics_integrity",
    "name": "Digital forensics and integrity",
    "family": "trust_governance",
    "purpose": "Preserve originals and assess hashes, structural anomalies, provenance and limitations.",
    "required_inputs": [
      "original_media",
      "container_stream_inventory",
      "sha256_manifest",
      "chain_of_custody_record"
    ],
    "optional_inputs": [
      "container_metadata",
      "bitstream_metadata",
      "c2pa_manifest",
      "human_annotations"
    ],
    "capabilities": [
      "hash_verification",
      "chain_of_custody",
      "structure_review",
      "provenance_validation",
      "anomaly_triage"
    ],
    "cannot_claim": [
      "authenticity solely from a hash or absence of detected anomalies"
    ],
    "intent_keywords": [
      "forensic",
      "forensics",
      "authenticity",
      "tampering",
      "integrity",
      "provenance",
      "hash",
      "manipulation"
    ]
  },
  {
    "id": "privacy_compliance",
    "name": "Privacy, consent and compliance",
    "family": "trust_governance",
    "purpose": "Classify sensitive data, minimize processing, apply redaction and retention controls.",
    "required_inputs": [
      "provider_media_content"
    ],
    "optional_inputs": [
      "decoded_video",
      "decoded_audio",
      "human_annotations"
    ],
    "capabilities": [
      "sensitive_content_detection",
      "redaction_plan",
      "retention_review",
      "access_scope_review"
    ],
    "cannot_claim": [
      "lawful basis or consent merely from the media contents"
    ],
    "intent_keywords": [
      "privacy",
      "consent",
      "redaction",
      "blur faces",
      "license plate",
      "retention",
      "compliance"
    ]
  },
  {
    "id": "science_research",
    "name": "Scientific and research analysis",
    "family": "specialist",
    "purpose": "Describe measurable visual phenomena and align them with validated experimental records.",
    "required_inputs": [
      "original_media",
      "measurement_calibration"
    ],
    "optional_inputs": [
      "camera_calibration",
      "sensor_telemetry",
      "external_context",
      "human_annotations",
      "clock_sync"
    ],
    "capabilities": [
      "measurement_readiness_review",
      "visual_phenomenon_analysis",
      "experiment_alignment",
      "uncertainty_report"
    ],
    "cannot_claim": [
      "physical measurements without calibration, scale and validated method"
    ],
    "intent_keywords": [
      "scientific",
      "research",
      "experiment",
      "measurement",
      "calibration",
      "astronomy",
      "microscopy",
      "physics"
    ]
  }
]);
export const PERSPECTIVES = PROFILES;
const BASELINE=["viewer_accessibility","video_media_engineer","forensics_integrity"];
const FOCUS={
 human_everyday:["viewer_accessibility"],
 media_engineering:["creator_editor","video_media_engineer","broadcast_ott"],
 hardware_embedded:["camera_sensor_isp","embedded_pipeline","os_media_stack"],
 compute_hpc:["cpu_gpu_accelerator","distributed_hpc"],
 connected_systems:["robotics_autonomy","drone_uav","automotive_adas"],
 scientific_specialist:["aerospace_launch","industrial_machine","medical_imaging","science_research"],
 defensive_security:["forensics_integrity","privacy_compliance"]
};
const VALID=new Set(["automatic","all_available",...Object.keys(FOCUS)]);
function normalizeIntentText(value){
 return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}
function matchesIntent(query,keyword){
 const normalizedQuery=" "+normalizeIntentText(query)+" ";
 const normalizedKeyword=normalizeIntentText(keyword);
 return normalizedKeyword.length>0&&normalizedQuery.includes(" "+normalizedKeyword+" ");
}
function normalizeEvidence(values){
 if(!Array.isArray(values)||values.length>64) throw new TypeError("availableEvidence must contain at most 64 entries.");
 const set=new Set();
 for(const value of values){
  if(typeof value!=="string"||!value.trim()||value.length>120) throw new TypeError("Evidence identifiers must be non-empty strings up to 120 characters.");
  set.add(value.trim().toLowerCase());
 }
 return set;
}
export function buildPerspectivePlan({query,availableEvidence=[],perspectiveFocus="automatic"}={}){
 if(typeof query!=="string"||!query.trim()||query.length>6000) throw new TypeError("query must be a non-empty string up to 6,000 characters.");
 if(typeof perspectiveFocus!=="string"||!VALID.has(perspectiveFocus)) throw new TypeError("Unsupported perspective focus.");
 const evidence=normalizeEvidence(availableEvidence);
 const byId=new Map(PROFILES.map(p=>[p.id,p]));
 let ids,reason;
 if(perspectiveFocus==="all_available"){ids=PROFILES.map(p=>p.id);reason="all_catalogued_perspectives";}
 else if(perspectiveFocus!=="automatic"){ids=FOCUS[perspectiveFocus];reason="user_selected_perspective_family";}
 else{
  const q=query.toLocaleLowerCase();ids=[...BASELINE];
  for(const p of PROFILES) if(p.intent_keywords.some(k=>matchesIntent(q,k))&&!ids.includes(p.id)) ids.push(p.id);
  reason="automatic_intent_routing";
 }
 const profiles=ids.map(id=>{
  const p=byId.get(id),required=p.required_inputs,missing=required.filter(x=>!evidence.has(x));
  return {perspective_id:p.id,name:p.name,family:p.family,purpose:p.purpose,status:missing.length?"needs_additional_evidence":"inputs_available_but_analyzer_not_executed",required_inputs:required,optional_inputs:p.optional_inputs,available_required_inputs:required.filter(x=>evidence.has(x)),missing_required_inputs:missing,catalogued_capabilities:p.capabilities,prohibited_overclaims:p.cannot_claim};
 });
 return {plan_version:"1.1.0",catalog_status:"serverless_planner_integrated; specialist_analyzers_not_integrated",execution_status:"plan_only_not_executed",query:query.trim(),requested_focus:perspectiveFocus,selection_reason:reason,available_evidence:[...evidence].sort(),selected_count:profiles.length,profiles,important_note:"This is a routing plan only. No specialist analyzer, decoder, forensic tool, hardware probe or external connector ran. Available prerequisites do not prove that a capability is implemented. Missing evidence remains unknown, not zero or absent."};
}
