import hashlib
import subprocess
import tempfile
import time
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import analyze


class MediaInventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.media_path = Path(self.temp_dir.name) / "sample.mp4"
        self.media_path.write_bytes(b"VDO.ai synthetic test media")

    def test_sha256_is_streamed_and_matches_reference(self):
        expected = hashlib.sha256(self.media_path.read_bytes()).hexdigest()
        self.assertEqual(analyze.sha256_file(self.media_path, block_size=4), expected)

    def test_report_inventories_stream_types_chapters_and_attachments(self):
        probe_data = {
            "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "30.5"},
            "streams": [
                {"index": 0, "codec_type": "video", "codec_name": "h264"},
                {"index": 1, "codec_type": "audio", "codec_name": "aac"},
                {"index": 2, "codec_type": "subtitle", "codec_name": "mov_text"},
                {"index": 3, "codec_type": "attachment", "codec_name": "ttf"},
                {"index": 4, "codec_type": "data", "codec_name": "bin_data"},
            ],
            "chapters": [{"id": 0}],
            "programs": [],
        }
        with patch.object(
            analyze,
            "run_ffprobe",
            return_value={"version": "ffprobe-test", "data": probe_data, "stderr": ""},
        ):
            report = analyze.inspect_media(self.media_path)

        self.assertEqual(report["summary"]["stream_counts"]["video"], 1)
        self.assertEqual(report["summary"]["stream_counts"]["audio"], 1)
        self.assertEqual(report["summary"]["stream_counts"]["subtitle"], 1)
        self.assertEqual(report["summary"]["stream_counts"]["attachment"], 1)
        self.assertEqual(report["summary"]["stream_counts"]["data"], 1)
        self.assertEqual(report["summary"]["chapter_count"], 1)
        self.assertEqual(len(report["subtitles"]), 1)
        self.assertEqual(len(report["attachments"]), 1)
        self.assertEqual(
            report["input"]["sha256"],
            hashlib.sha256(self.media_path.read_bytes()).hexdigest(),
        )

    def test_possible_encryption_marker_is_not_called_a_decryption(self):
        probe_data = {
            "format": {"format_name": "mov"},
            "streams": [{"codec_type": "video", "codec_tag_string": "encv"}],
        }
        result = analyze._protection_indicators(probe_data)
        self.assertEqual(result["status"], "possible_indicators_found")
        self.assertIn("encv", result["indicators"])
        self.assertIn("indicator only", result["interpretation"])

    def test_absent_markers_are_reported_as_unknown_not_unencrypted(self):
        result = analyze._protection_indicators({"streams": [{"codec_type": "video"}]})
        self.assertEqual(result["status"], "not_observed_by_ffprobe")
        self.assertIn("does not prove", result["interpretation"])

    def test_hash_change_during_probe_is_reported(self):
        probe_data = {"format": {"format_name": "mov"}, "streams": []}
        with patch.object(
            analyze,
            "run_ffprobe",
            return_value={"version": "ffprobe-test", "data": probe_data, "stderr": ""},
        ), patch.object(analyze, "sha256_file", side_effect=["before", "after"]):
            report = analyze.inspect_media(self.media_path)
        self.assertFalse(report["integrity_check"]["stable_during_inspection"])
        self.assertIn("changed while", report["warnings"][0])

    def test_cancellation_is_checked_before_hashing_or_starting_ffprobe(self):
        with patch.object(analyze, "run_ffprobe") as probe:
            with self.assertRaises(analyze.MediaInspectionCancelled):
                analyze.inspect_media(self.media_path, cancel_check=lambda: True)
            probe.assert_not_called()

    def test_cancellation_terminates_a_running_ffprobe_child_process(self):
        checks = 0

        def cancel_after_first_poll():
            nonlocal checks
            checks += 1
            return checks >= 2

        started = time.monotonic()
        with self.assertRaises(analyze.MediaInspectionCancelled):
            analyze._run_cancellable_process(
                [sys.executable, "-c", "import time; time.sleep(10)"],
                timeout_seconds=20,
                cancel_check=cancel_after_first_poll,
            )
        self.assertLess(time.monotonic() - started, 3)

    def test_failure_to_check_cancellation_stops_child_process(self):
        checks = 0
        children = []
        real_popen = subprocess.Popen

        def tracked_popen(*args, **kwargs):
            child = real_popen(*args, **kwargs)
            children.append(child)
            return child

        def broken_cancel_check():
            nonlocal checks
            checks += 1
            if checks >= 2:
                raise OSError("temporary sqlite error")
            return False

        with patch.object(analyze.subprocess, "Popen", side_effect=tracked_popen):
            with self.assertRaisesRegex(analyze.MediaInspectionError, "cancellation state"):
                analyze._run_cancellable_process(
                    [sys.executable, "-c", "import time; time.sleep(10)"],
                    timeout_seconds=20,
                    cancel_check=broken_cancel_check,
                )

        self.assertEqual(len(children), 1)
        self.assertIsNotNone(children[0].poll())
        children[0].communicate()

    def test_empty_file_is_rejected_before_probe(self):
        self.media_path.write_bytes(b"")
        with patch.object(analyze, "run_ffprobe") as probe:
            with self.assertRaises(analyze.MediaInspectionError):
                analyze.inspect_media(self.media_path)
            probe.assert_not_called()


if __name__ == "__main__":
    unittest.main()
