/**
 * Server-side evidence-aware perspective routing. Plans only; executes no analyzers.
 */
const PROFILES = Object.freeze([
  {
    "id": "viewer_accessibility",
    "name": "Viewer and accessibility",
    "family": "human_media",
    "required_inputs": [
      "provider_media_content"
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
    ]
  },
  {
    "id": "creator_editor",
    "name": "Creator, editor and cinematographer",
    "family": "human_media",
    "required_inputs": [
      "provider_video_content"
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
    ],
    "capabilities": [
      "shot_boundary_review",
      "transition_detection",
      "overlay_inventory",
      "audio_visual_edit_review"
    ],
    "cannot_claim": [
      "exact editing history without project files or supporting provenance"
    ]
  },
  {
    "id": "video_media_engineer",
    "name": "Video and media engineer",
    "family": "media_technical",
    "required_inputs": [
      "original_media",
      "container_stream_inventory"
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
    ]
  },
  {
    "id": "camera_sensor_isp",
    "name": "Camera sensor and ISP",
    "family": "capture_hardware",
    "required_inputs": [
      "original_media",
      "camera_capture_metadata"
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
    ],
    "capabilities": [
      "capture_metadata_review",
      "calibration_review",
      "sensor_timeline_alignment",
      "isp_pipeline_review"
    ],
    "cannot_claim": [
      "raw sensor measurements if only a lossy encoded export is supplied"
    ]
  },
  {
    "id": "embedded_pipeline",
    "name": "Embedded device and hardware pipeline",
    "family": "capture_hardware",
    "required_inputs": [
      "original_media",
      "runtime_logs"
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
    ],
    "capabilities": [
      "pipeline_state_review",
      "buffer_drop_review",
      "clock_domain_review",
      "resource_constraint_review"
    ],
    "cannot_claim": [
      "runtime hardware state from the media file alone"
    ]
  },
  {
    "id": "os_media_stack",
    "name": "Operating system, driver and media software",
    "family": "software_system",
    "required_inputs": [
      "original_media",
      "os_driver_info"
    ],
    "intent_keywords": [
      "operating system",
      "os",
      "driver",
      "gstreamer",
      "decoder",
      "media framework",
      "pixel format"
    ],
    "capabilities": [
      "decoder_path_review",
      "driver_compatibility_review",
      "framework_diagnostics",
      "pixel_format_path_review"
    ],
    "cannot_claim": [
      "which decoder actually ran without runtime evidence"
    ]
  },
  {
    "id": "cpu_gpu_accelerator",
    "name": "CPU, GPU, NPU, DSP and FPGA",
    "family": "compute_hardware",
    "required_inputs": [
      "original_media",
      "runtime_logs",
      "cpu_gpu_metrics"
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
    ],
    "capabilities": [
      "accelerator_path_review",
      "latency_review",
      "memory_transfer_review",
      "throughput_analysis"
    ],
    "cannot_claim": [
      "GPU/NPU utilization from video pixels or metadata alone"
    ]
  },
  {
    "id": "distributed_hpc",
    "name": "Distributed computing and supercomputer",
    "family": "compute_hardware",
    "required_inputs": [
      "original_media",
      "runtime_logs"
    ],
    "intent_keywords": [
      "supercomputer",
      "hpc",
      "cluster",
      "distributed",
      "parallel processing",
      "compute nodes"
    ],
    "capabilities": [
      "job_lineage_review",
      "parallel_partition_plan",
      "resource_profile_review",
      "merge_consistency_review"
    ],
    "cannot_claim": [
      "supercomputer execution unless cluster job and runtime evidence is supplied"
    ]
  },
  {
    "id": "robotics_autonomy",
    "name": "Robotics and autonomous systems",
    "family": "connected_system",
    "required_inputs": [
      "original_media",
      "rosbag_topics"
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
    ],
    "capabilities": [
      "sensor_fusion_timeline",
      "pose_context_review",
      "topic_alignment",
      "robot_event_retrieval"
    ],
    "cannot_claim": [
      "robot position or state without the corresponding sensor/log source"
    ]
  },
  {
    "id": "drone_uav",
    "name": "Drone and UAV camera/flight system",
    "family": "connected_system",
    "required_inputs": [
      "original_media",
      "mavlink_log"
    ],
    "intent_keywords": [
      "drone",
      "uav",
      "mavlink",
      "flight controller",
      "drone telemetry"
    ],
    "capabilities": [
      "camera_stream_review",
      "flight_video_alignment",
      "telemetry_plotting",
      "capture_status_review"
    ],
    "cannot_claim": [
      "flight variables absent from telemetry or validated measurements"
    ]
  },
  {
    "id": "automotive_adas",
    "name": "Automotive and ADAS",
    "family": "connected_system",
    "required_inputs": [
      "original_media",
      "can_vehicle_logs"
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
    ],
    "capabilities": [
      "vehicle_event_alignment",
      "sensor_fusion_review",
      "adas_event_timeline",
      "road_scene_search"
    ],
    "cannot_claim": [
      "brake, speed or steering state without vehicle records"
    ]
  },
  {
    "id": "aerospace_launch",
    "name": "Aerospace, launch and spacecraft",
    "family": "connected_system",
    "required_inputs": [
      "original_media",
      "flight_telemetry",
      "clock_sync"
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
    ],
    "capabilities": [
      "flight_timeline_alignment",
      "telemetry_plotting",
      "mission_event_correlation",
      "sensor_data_review"
    ],
    "cannot_claim": [
      "altitude, velocity, acceleration, stage state or attitude from video alone"
    ]
  },
  {
    "id": "industrial_machine",
    "name": "Industrial inspection and machine monitoring",
    "family": "connected_system",
    "required_inputs": [
      "original_media",
      "industrial_plc_logs"
    ],
    "intent_keywords": [
      "industrial",
      "plc",
      "scada",
      "factory",
      "machine monitoring",
      "thermal inspection",
      "manufacturing"
    ],
    "capabilities": [
      "machine_event_alignment",
      "inspection_review",
      "thermal_measurement_review",
      "process_timeline"
    ],
    "cannot_claim": [
      "physical temperature or machine state without calibrated source data"
    ]
  },
  {
    "id": "medical_imaging",
    "name": "Medical imaging and procedure video",
    "family": "specialist",
    "required_inputs": [
      "original_media",
      "dicom_rtv_metadata"
    ],
    "intent_keywords": [
      "medical",
      "surgical",
      "surgery",
      "dicom",
      "endoscopy",
      "ultrasound",
      "patient"
    ],
    "capabilities": [
      "medical_stream_inventory",
      "metadata_alignment",
      "procedure_timeline",
      "privacy_review"
    ],
    "cannot_claim": [
      "diagnosis or patient identity based on unsupported media inference"
    ]
  },
  {
    "id": "broadcast_ott",
    "name": "Broadcast and OTT operations",
    "family": "specialist",
    "required_inputs": [
      "original_media",
      "broadcast_manifest"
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
    ],
    "capabilities": [
      "manifest_inspection",
      "segment_gap_review",
      "rendition_comparison",
      "cue_timeline"
    ],
    "cannot_claim": [
      "manifest or cue data not supplied with the media"
    ]
  },
  {
    "id": "forensics_integrity",
    "name": "Digital forensics and integrity",
    "family": "trust_governance",
    "required_inputs": [
      "original_media",
      "container_stream_inventory",
      "sha256_manifest",
      "chain_of_custody_record"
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
    ]
  },
  {
    "id": "privacy_compliance",
    "name": "Privacy, consent and compliance",
    "family": "trust_governance",
    "required_inputs": [
      "provider_media_content"
    ],
    "intent_keywords": [
      "privacy",
      "consent",
      "redaction",
      "blur faces",
      "license plate",
      "retention",
      "compliance"
    ],
    "capabilities": [
      "sensitive_content_detection",
      "redaction_plan",
      "retention_review",
      "access_scope_review"
    ],
    "cannot_claim": [
      "lawful basis or consent merely from the media contents"
    ]
  },
  {
    "id": "science_research",
    "name": "Scientific and research analysis",
    "family": "specialist",
    "required_inputs": [
      "original_media",
      "measurement_calibration"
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
    ],
    "capabilities": [
      "measurement_readiness_review",
      "visual_phenomenon_analysis",
      "experiment_alignment",
      "uncertainty_report"
    ],
    "cannot_claim": [
      "physical measurements without calibration, scale and validated method"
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
  for(const p of PROFILES) if(p.intent_keywords.some(k=>q.includes(k.toLocaleLowerCase()))&&!ids.includes(p.id)) ids.push(p.id);
  reason="automatic_intent_routing";
 }
 const profiles=ids.map(id=>{
  const p=byId.get(id),required=p.required_inputs,missing=required.filter(x=>!evidence.has(x));
  return {perspective_id:p.id,name:p.name,family:p.family,status:missing.length?"needs_additional_evidence":"inputs_available_but_analyzer_not_executed",required_inputs:required,available_required_inputs:required.filter(x=>evidence.has(x)),missing_required_inputs:missing,catalogued_capabilities:p.capabilities,prohibited_overclaims:p.cannot_claim};
 });
 return {plan_version:"1.1.0",catalog_status:"serverless_planner_integrated; specialist_analyzers_not_integrated",execution_status:"plan_only_not_executed",query:query.trim(),requested_focus:perspectiveFocus,selection_reason:reason,available_evidence:[...evidence].sort(),selected_count:profiles.length,profiles,important_note:"This is a routing plan only. No specialist analyzer, decoder, forensic tool, hardware probe or external connector ran. Available prerequisites do not prove that a capability is implemented. Missing evidence remains unknown, not zero or absent."};
}
