from __future__ import annotations

import hashlib
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

from app import JobStore, Settings
from maintenance import BackupError, create_backup, restore_backup, verify_backup

SECRET = hashlib.sha256(b"vdoai-worker-maintenance-tests").hexdigest()
JOB_ID = "forensics_11111111111111111111111111111111"
ASSET_ID = "asset_22222222222222222222222222222222"


class WorkerMaintenanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data_dir = self.root / "data"
        self.store = JobStore(self.data_dir)
        self.payload = {
            "job_id": JOB_ID,
            "asset_id": ASSET_ID,
            "total_bytes": 1024,
            "chunk_bytes": 3 * 1024 * 1024,
            "chunk_count": 1,
            "chunk_sha256": [hashlib.sha256(b"fixture").hexdigest()],
            "source_gateway_url": "https://api-v2.appdeploy.ai/app/test/source",
            "result_callback_url": "https://api-v2.appdeploy.ai/app/test/result",
            "original_name": "fixture.mp4",
            "mime_type": "video/mp4",
        }
        self.store.enqueue(self.payload)
        self.report_dir = self.data_dir / "reports"
        self.report_dir.mkdir(parents=True)
        self.report_path = self.report_dir / (JOB_ID + ".json")
        self.report_path.write_text(json.dumps({"job_id": JOB_ID, "status": "callback_failed"}), encoding="utf-8")
        self.work_dir = self.data_dir / "work"
        self.work_dir.mkdir()
        (self.work_dir / "temporary-media.bin").write_bytes(b"must not be in backup")

    def test_backup_restore_preserves_queue_and_callback_report(self):
        archive = self.root / "scheduled" / "worker-state.tar.gz"
        created = create_backup(self.data_dir, archive)
        self.assertEqual(created["integrity_check"], "ok")
        self.assertEqual(created["job_count"], 1)
        self.assertEqual(created["report_count"], 1)
        self.assertEqual(verify_backup(archive)["integrity_check"], "ok")

        # Prove this is a snapshot rather than a pointer to the live database.
        with self.store._connect() as db:
            db.execute("UPDATE jobs SET status='completed' WHERE job_id=?", (JOB_ID,))
        restored = self.root / "restore" / "worker-data"
        result = restore_backup(archive, restored)
        self.assertEqual(result["job_count"], 1)
        self.assertEqual(result["report_count"], 1)

        # The restored archive itself contains only the standalone snapshot. Opening
        # the queue below switches SQLite into WAL mode and may create sidecar files.
        self.assertFalse((restored / "jobs.sqlite3-wal").exists())
        self.assertFalse((restored / "jobs.sqlite3-shm").exists())
        recovered = JobStore(restored)
        self.assertEqual(recovered.get(JOB_ID)["status"], "queued")
        self.assertEqual(
            (restored / "reports" / (JOB_ID + ".json")).read_text(encoding="utf-8"),
            self.report_path.read_text(encoding="utf-8"),
        )
        self.assertFalse((restored / "work").exists())

    def test_restore_refuses_to_overwrite_existing_data(self):
        archive = self.root / "worker-state.tar.gz"
        create_backup(self.data_dir, archive)
        destination = self.root / "existing-worker-data"
        destination.mkdir()
        marker = destination / "keep.txt"
        marker.write_text("preserve me", encoding="utf-8")
        with self.assertRaisesRegex(BackupError, "already exists"):
            restore_backup(archive, destination)
        self.assertEqual(marker.read_text(encoding="utf-8"), "preserve me")

    def test_backup_rejects_unexpected_report_files(self):
        (self.report_dir / "manual-note.txt").write_text("not a worker report", encoding="utf-8")
        with self.assertRaisesRegex(BackupError, "Unexpected file"):
            create_backup(self.data_dir, self.root / "worker-state.tar.gz")

    def test_archive_rejects_path_traversal(self):
        archive_path = self.root / "malicious.tar.gz"
        with tarfile.open(archive_path, "w:gz") as archive:
            payload = b"outside"
            entry = tarfile.TarInfo("../outside.txt")
            entry.size = len(payload)
            archive.addfile(entry, io.BytesIO(payload))
        with self.assertRaisesRegex(BackupError, "unsafe path"):
            verify_backup(archive_path)
        self.assertFalse((self.root.parent / "outside.txt").exists())

    def test_archive_rejects_invalid_report_checksum(self):
        valid_archive = self.root / "valid-worker-state.tar.gz"
        create_backup(self.data_dir, valid_archive)
        archive_path = self.root / "tampered.tar.gz"
        with tarfile.open(valid_archive, "r:gz") as original, tarfile.open(archive_path, "w:gz") as tampered:
            for member in original.getmembers():
                source = original.extractfile(member)
                self.assertIsNotNone(source)
                payload = source.read()
                source.close()
                if member.name.startswith("reports/"):
                    payload = payload[:-1] + (b"!" if payload else b"!")
                replacement = tarfile.TarInfo(member.name)
                replacement.size = len(payload)
                replacement.mode = 0o600
                tampered.addfile(replacement, io.BytesIO(payload))
        with self.assertRaisesRegex(BackupError, "SHA-256"):
            verify_backup(archive_path)


if __name__ == "__main__":
    unittest.main()
