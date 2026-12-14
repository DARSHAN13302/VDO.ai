import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {PERSPECTIVES,buildPerspectivePlan} from "./perspective-planner.mjs";
test("automatic routing selects aerospace and reports missing telemetry",()=>{
 const p=buildPerspectivePlan({query:"Analyze rocket launch video and estimate altitude",availableEvidence:["original_media","provider_media_content","provider_video_content"]});
 const x=p.profiles.find(v=>v.perspective_id==="aerospace_launch");
 assert.ok(x);assert.equal(x.status,"needs_additional_evidence");
 assert.ok(x.missing_required_inputs.includes("flight_telemetry"));assert.ok(x.missing_required_inputs.includes("clock_sync"));
 assert.equal(p.execution_status,"plan_only_not_executed");
});
test("media-engineering focus reports missing container inventory",()=>{
 const p=buildPerspectivePlan({query:"Inspect MP4",availableEvidence:["original_media"],perspectiveFocus:"media_engineering"});
 const x=p.profiles.find(v=>v.perspective_id==="video_media_engineer");
 assert.ok(x.missing_required_inputs.includes("container_stream_inventory"));
});
test("all mode returns the 18-profile catalog without claiming execution",()=>{
 const p=buildPerspectivePlan({query:"Review",availableEvidence:["provider_media_content"],perspectiveFocus:"all_available"});
 assert.equal(p.selected_count,18);assert.equal(p.execution_status,"plan_only_not_executed");
});
test("connected-system focus is bounded and unknown values fail",()=>{
 const p=buildPerspectivePlan({query:"robotics",perspectiveFocus:"connected_systems"});
 assert.deepEqual(p.profiles.map(x=>x.perspective_id),["robotics_autonomy","drone_uav","automotive_adas"]);
 assert.throws(()=>buildPerspectivePlan({query:"x",perspectiveFocus:"bad"}),/Unsupported/);
});
test("server catalog matches canonical registry",async()=>{
 const raw=await readFile(new URL("../workers/perspective_engine/registry.json",import.meta.url),"utf8");
 assert.deepEqual(PERSPECTIVES,JSON.parse(raw).perspectives);
});
test("invalid query and evidence are rejected",()=>{
 assert.throws(()=>buildPerspectivePlan({query:" "}),/query must/);
 assert.throws(()=>buildPerspectivePlan({query:"x",availableEvidence:[" "]}),/Evidence identifiers/);
});

test("automatic routing does not match short keywords inside unrelated words",()=>{
 const p=buildPerspectivePlan({
  query:"Estimate the cost of cross-border video processing",
  availableEvidence:["original_media","container_stream_inventory","sha256_manifest","chain_of_custody_record","provider_media_content","provider_video_content"]
 });
 const ids=new Set(p.profiles.map(x=>x.perspective_id));
 assert.equal(ids.has("os_media_stack"),false);
 assert.equal(ids.has("robotics_autonomy"),false);
});
