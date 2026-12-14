import unittest
from engine import build_plan

class PerspectivePlannerTests(unittest.TestCase):
    def test_rocket_video_requires_telemetry_and_clock_sync(self):
        p = build_plan("Analyze rocket launch video and estimate altitude", ["original_media","decoded_video"])
        profile = next(x for x in p["profiles"] if x["perspective_id"] == "aerospace_launch")
        self.assertEqual(profile["status"], "needs_additional_evidence")
        self.assertIn("flight_telemetry", profile["missing_required_inputs"])
        self.assertIn("clock_sync", profile["missing_required_inputs"])

    def test_robotics_profile_is_routed_and_requires_ros_topics(self):
        p = build_plan("Compare robot video with ROS2 lidar and IMU", ["original_media"])
        profile = next(x for x in p["profiles"] if x["perspective_id"] == "robotics_autonomy")
        self.assertIn("rosbag_topics", profile["missing_required_inputs"])

    def test_gpu_and_supercomputer_are_distinct_profiles(self):
        p = build_plan("Inspect GPU acceleration on a supercomputer", ["original_media"])
        ids = {x["perspective_id"] for x in p["profiles"]}
        self.assertIn("cpu_gpu_accelerator", ids)
        self.assertIn("distributed_hpc", ids)

    def test_all_mode_does_not_fake_missing_evidence(self):
        p = build_plan("inspect file", ["original_media"], mode="all")
        profile = next(x for x in p["profiles"] if x["perspective_id"] == "aerospace_launch")
        self.assertEqual(profile["status"], "needs_additional_evidence")

    def test_forensics_requires_hash_inventory_and_chain_of_custody(self):
        p = build_plan("Review forensic provenance", ["original_media"], perspective_ids=["forensics_integrity"])
        profile = p["profiles"][0]
        self.assertEqual(profile["status"], "needs_additional_evidence")
        self.assertIn("sha256_manifest", profile["missing_required_inputs"])
        self.assertIn("chain_of_custody_record", profile["missing_required_inputs"])
        self.assertIn("container_stream_inventory", profile["missing_required_inputs"])

    def test_short_keywords_do_not_match_inside_unrelated_words(self):
        p = build_plan(
            "Estimate the cost of cross-border video processing",
            ["original_media", "container_stream_inventory", "sha256_manifest",
             "chain_of_custody_record", "provider_media_content", "provider_video_content"],
        )
        ids = {x["perspective_id"] for x in p["profiles"]}
        self.assertNotIn("os_media_stack", ids)
        self.assertNotIn("robotics_autonomy", ids)

    def test_unknown_profile_rejected(self):
        with self.assertRaises(ValueError):
            build_plan("analyze", ["original_media"], perspective_ids=["imaginary_profile"])

if __name__ == "__main__":
    unittest.main()
