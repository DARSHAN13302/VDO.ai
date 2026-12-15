from __future__ import annotations
import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from pathlib import Path
import httpx
from fastapi.testclient import TestClient
from app import ForensicsRunner, JobStore, QueueCapacityError, Settings, create_app, _worker_loop
from analyze import MediaInspectionCancelled

SECRET = hashlib.sha256(b"vdoai-worker-service-unit-test").hexdigest()
JOB_ID = "forensics_11111111111111111111111111111111"
ASSET_ID = "asset_22222222222222222222222222222222"
GATEWAY = "https://api-v2.appdeploy.ai/app/test/api/internal/forensics/source-chunk"
CALLBACK = "https://api-v2.appdeploy.ai/app/test/api/internal/forensics/result"
CHUNK = b"small deterministic test media"


def fake_report(path: Path, timeout_seconds: int = 10, cancel_check=None) -> dict:
    data = path.read_bytes()
    return {
        "schema_version": "1.0", "product": "VDO.ai",
        "input": {"filename": path.name, "size_bytes": len(data),
                  "sha256": hashlib.sha256(data).hexdigest(), "hash_algorithm": "SHA-256"},
        "integrity_check": {"stable_during_inspection": True, "note": "stable"},
        "tool": {"name": "FFprobe", "version": "fixture"},
        "summary": {"container_format_names": "fixture", "duration_seconds": "1.0",
                    "stream_counts": {"video": 1, "audio": 0}},
        "streams": [{"index": 0, "codec_type": "video"}],
        "chapters": [], "programs": [], "subtitles": [], "attachments": [],
        "protection_indicators": {"status": "not_observed_by_ffprobe", "indicators": []},
        "warnings": [], "limitations": [],
    }


class WorkerServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data_dir = Path(self.temp.name)
        self.settings = Settings(shared_secret=SECRET, data_dir=self.data_dir,
            allowed_gateway_hosts=frozenset({"api-v2.appdeploy.ai"}),
            allowed_storage_suffixes=(".example.com",), callback_attempts=1)

    def payload(self, digest: str | None = None) -> dict:
        return {"job_id": JOB_ID, "asset_id": ASSET_ID, "total_bytes": len(CHUNK),
            "chunk_bytes": 3 * 1024 * 1024, "chunk_count": 1,
            "chunk_sha256": [digest or hashlib.sha256(CHUNK).hexdigest()],
            "source_gateway_url": GATEWAY, "result_callback_url": CALLBACK,
            "original_name": "sample.mp4", "mime_type": "video/mp4"}

    def test_readyz_requires_worker_and_all_runtime_dependencies(self):
        app = create_app(self.settings, start_worker=True)
        with patch("app.shutil.which", return_value="/usr/bin/ffprobe"):
            with TestClient(app) as client:
                response = client.get("/readyz")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ready")
        self.assertTrue(all(response.json()["checks"].values()))

    def test_readyz_fails_closed_when_ffprobe_is_missing(self):
        app = create_app(self.settings, start_worker=True)
        with patch("app.shutil.which", return_value=None):
            with TestClient(app) as client:
                response = client.get("/readyz")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["checks"]["ffprobe"], False)

    def test_metrics_are_authenticated_and_aggregate_only(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        app = create_app(self.settings, start_worker=False)
        with TestClient(app) as client:
            denied = client.get("/v1/metrics")
            response = client.get("/v1/metrics", headers={"Authorization": "Bearer " + SECRET})
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["queue"]["queue_depth"], 1)
        self.assertEqual(body["queue"]["status_counts"], {"queued": 1})
        self.assertEqual(body["queue"]["queued_bytes"], len(CHUNK))
        self.assertIsNotNone(body["queue"]["oldest_queued_age_seconds"])
        self.assertGreater(body["storage"]["free_bytes"], 0)
        self.assertNotIn(JOB_ID, json.dumps(body))
        self.assertNotIn(ASSET_ID, json.dumps(body))

    def test_worker_loop_recovers_after_transient_queue_poll_error(self):
        stop = threading.Event()

        class FlakyStore:
            attempts = 0

            def claim_next(self):
                self.attempts += 1
                if self.attempts == 1:
                    raise sqlite3.OperationalError("database is temporarily locked")
                stop.set()
                return None

        store = FlakyStore()
        _worker_loop(stop, store, runner=None, poll_seconds=0.001)
        self.assertEqual(store.attempts, 2)

    def test_worker_loop_reports_unexpected_job_crash_and_keeps_polling(self):
        stop = threading.Event()
        failure_codes = []

        class OneJobStore:
            calls = 0

            def claim_next(self):
                self.calls += 1
                if self.calls == 1:
                    return {"job_id": JOB_ID, "payload_json": json.dumps({"job_id": JOB_ID})}
                stop.set()
                return None

        class BrokenRunner:
            def process(self, job):
                raise RuntimeError("internal implementation detail")

            def _publish_failure(self, payload, error_code):
                failure_codes.append(error_code)

        store = OneJobStore()
        _worker_loop(stop, store, BrokenRunner(), poll_seconds=0.001)
        self.assertEqual(failure_codes, ["worker_internal_error"])
        self.assertEqual(store.calls, 2)

    def test_api_requires_shared_token(self):
        app = create_app(self.settings, start_worker=False)
        with TestClient(app) as client:
            response = client.post("/v1/jobs", json=self.payload())
        self.assertEqual(response.status_code, 401)

    def test_queue_capacity_rejects_new_work_without_blocking_idempotent_retries(self):
        store = JobStore(self.data_dir)
        row, created = store.enqueue(self.payload(), max_pending_jobs=1, max_pending_bytes=1024)
        self.assertTrue(created)
        duplicate, duplicate_created = store.enqueue(
            self.payload(), max_pending_jobs=1, max_pending_bytes=1024,
        )
        self.assertFalse(duplicate_created)
        self.assertEqual(duplicate["job_id"], row["job_id"])
        second = self.payload()
        second["job_id"] = "forensics_33333333333333333333333333333333"
        with self.assertRaises(QueueCapacityError):
            store.enqueue(second, max_pending_jobs=1, max_pending_bytes=1024)

    def test_queue_byte_budget_rejects_oversized_pending_total(self):
        store = JobStore(self.data_dir)
        payload = self.payload()
        payload["total_bytes"] = 600
        store.enqueue(payload, max_pending_jobs=10, max_pending_bytes=1000)
        second = dict(payload)
        second["job_id"] = "forensics_33333333333333333333333333333333"
        second["asset_id"] = "asset_44444444444444444444444444444444"
        with self.assertRaises(QueueCapacityError):
            store.enqueue(second, max_pending_jobs=10, max_pending_bytes=1000)

    def test_job_submission_is_idempotent_but_rejects_payload_reuse(self):
        store = JobStore(self.data_dir)
        row, created = store.enqueue(self.payload())
        self.assertTrue(created)
        again, created_again = store.enqueue(self.payload())
        self.assertFalse(created_again)
        self.assertEqual(row["job_id"], again["job_id"])
        changed = self.payload()
        changed["original_name"] = "different.mp4"
        with self.assertRaises(ValueError):
            store.enqueue(changed)

    def test_api_returns_retryable_rate_limit_when_queue_is_full(self):
        settings = Settings(
            shared_secret=SECRET,
            data_dir=self.data_dir,
            allowed_gateway_hosts=frozenset({"api-v2.appdeploy.ai"}),
            allowed_storage_suffixes=(".example.com",),
            max_pending_jobs=1,
            max_pending_bytes=1024,
        )
        store = JobStore(self.data_dir)
        store.enqueue(self.payload(), max_pending_jobs=1, max_pending_bytes=1024)
        app = create_app(settings, start_worker=False)
        second = self.payload()
        second["job_id"] = "forensics_33333333333333333333333333333333"
        with TestClient(app) as client:
            response = client.post("/v1/jobs", json=second,
                headers={"Authorization": "Bearer " + SECRET})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers.get("retry-after"), "30")
        self.assertIn("at capacity", response.json()["detail"])

    def test_invalid_gateway_host_is_rejected(self):
        app = create_app(self.settings, start_worker=False)
        payload = self.payload()
        payload["source_gateway_url"] = "https://127.0.0.1/private"
        with TestClient(app) as client:
            response = client.post("/v1/jobs", json=payload,
                headers={"Authorization": "Bearer " + SECRET})
        self.assertEqual(response.status_code, 422)

    def test_runner_downloads_verifies_inspects_and_publishes(self):
        callbacks = []
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/source-chunk"):
                return httpx.Response(200, json={"chunkIndex": 0, "sizeBytes": len(CHUNK),
                    "sha256": hashlib.sha256(CHUNK).hexdigest(),
                    "downloadUrl": "https://objects.example.com/chunk-0"})
            if request.url.host == "objects.example.com":
                return httpx.Response(200, content=CHUNK)
            if request.url.path.endswith("/result"):
                callbacks.append(json.loads(request.content.decode("utf-8")))
                return httpx.Response(200, json={"stored": True})
            return httpx.Response(404)

        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        job = store.claim_next()
        runner = ForensicsRunner(self.settings, store, inspector=fake_report,
                                  transport=httpx.MockTransport(handler))
        runner.process(job)
        saved = store.get(JOB_ID)
        self.assertEqual(saved["status"], "completed")
        self.assertEqual(saved["progress_bytes"], len(CHUNK))
        self.assertEqual(len(callbacks), 1)
        self.assertTrue(callbacks[0]["report"]["acquisition"]["all_chunk_hashes_verified"])
        self.assertEqual(callbacks[0]["report"]["input"]["sha256"], hashlib.sha256(CHUNK).hexdigest())

    def test_runner_rejects_chunk_hash_mismatch(self):
        callbacks = []
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/source-chunk"):
                return httpx.Response(200, json={"chunkIndex": 0, "sizeBytes": len(CHUNK),
                    "sha256": hashlib.sha256(CHUNK).hexdigest(),
                    "downloadUrl": "https://objects.example.com/chunk-0"})
            if request.url.host == "objects.example.com":
                return httpx.Response(200, content=CHUNK)
            if request.url.path.endswith("/result"):
                callbacks.append(json.loads(request.content.decode("utf-8")))
                return httpx.Response(200)
            return httpx.Response(404)

        store = JobStore(self.data_dir)
        store.enqueue(self.payload(digest="0" * 64))
        job = store.claim_next()
        runner = ForensicsRunner(self.settings, store, inspector=fake_report,
                                  transport=httpx.MockTransport(handler))
        runner.process(job)
        saved = store.get(JOB_ID)
        self.assertEqual(saved["status"], "failed")
        self.assertEqual(saved["error_code"], "source_manifest_hash_mismatch")
        self.assertEqual(callbacks[0]["status"], "failed")

    def test_callback_failure_can_be_retried_without_reprocessing_source(self):
        callback_attempts = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/source-chunk"):
                return httpx.Response(200, json={
                    "chunkIndex": 0,
                    "sizeBytes": len(CHUNK),
                    "sha256": hashlib.sha256(CHUNK).hexdigest(),
                    "downloadUrl": "https://objects.example.com/chunk-0",
                })
            if request.url.host == "objects.example.com":
                return httpx.Response(200, content=CHUNK)
            if request.url.path.endswith("/result"):
                callback_attempts.append(json.loads(request.content.decode("utf-8")))
                if len(callback_attempts) == 1:
                    return httpx.Response(503, json={"error": "temporary"})
                return httpx.Response(200, json={"stored": True})
            return httpx.Response(404)

        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        job = store.claim_next()
        runner = ForensicsRunner(
            self.settings,
            store,
            inspector=fake_report,
            transport=httpx.MockTransport(handler),
        )
        runner.process(job)
        self.assertEqual(store.get(JOB_ID)["status"], "callback_failed")
        report_path = self.data_dir / "reports" / (JOB_ID + ".json")
        self.assertTrue(report_path.is_file())

        result = runner.retry_callback(JOB_ID)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(store.get(JOB_ID)["status"], "completed")
        self.assertEqual(len(callback_attempts), 2)
        self.assertFalse(report_path.exists())

    def test_failed_inspection_callback_can_be_retried(self):
        callback_attempts = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/source-chunk"):
                return httpx.Response(200, json={
                    "chunkIndex": 0,
                    "sizeBytes": len(CHUNK),
                    "sha256": hashlib.sha256(CHUNK).hexdigest(),
                    "downloadUrl": "https://objects.example.com/chunk-0",
                })
            if request.url.host == "objects.example.com":
                return httpx.Response(200, content=CHUNK)
            if request.url.path.endswith("/result"):
                callback_attempts.append(json.loads(request.content.decode("utf-8")))
                if len(callback_attempts) == 1:
                    return httpx.Response(503, json={"error": "temporary"})
                return httpx.Response(200, json={"stored": True})
            return httpx.Response(404)

        def failing_inspector(path: Path, timeout_seconds: int = 10, cancel_check=None) -> dict:
            raise RuntimeError("ffprobe_failed")

        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        job = store.claim_next()
        runner = ForensicsRunner(
            self.settings,
            store,
            inspector=failing_inspector,
            transport=httpx.MockTransport(handler),
        )
        runner.process(job)
        self.assertEqual(store.get(JOB_ID)["status"], "callback_failed")
        self.assertEqual(store.get(JOB_ID)["error_code"], "media_inspection_failed")

        result = runner.retry_callback(JOB_ID)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(store.get(JOB_ID)["status"], "failed")
        self.assertEqual(len(callback_attempts), 2)
        self.assertEqual(callback_attempts[1]["status"], "failed")
        self.assertEqual(callback_attempts[1]["errorCode"], "media_inspection_failed")

    def test_cancel_queued_job(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        self.assertEqual(store.request_cancel(JOB_ID), "cancelled")
        self.assertEqual(store.get(JOB_ID)["status"], "cancelled")

    def test_cancel_rejects_path_like_persisted_job_identifier(self):
        store = JobStore(self.data_dir)
        reports_dir = self.data_dir / "reports"
        reports_dir.mkdir(parents=True, exist_ok=True)
        outside_report = self.data_dir.parent / (self.data_dir.name + "-outside.json")
        outside_report.write_text("keep-this-file", encoding="utf-8")
        malicious_job_id = "../../" + outside_report.stem
        now = "2026-12-15T00:00:00+00:00"
        with store._connect() as db:
            db.execute(
                """INSERT INTO jobs
                (job_id,asset_id,payload_json,status,stage,progress_bytes,total_bytes,
                 attempts,cancel_requested,error_code,created_at,updated_at)
                VALUES (?,?,?,'callback_failed','callback_failed',0,1,0,0,NULL,?,?)""",
                (malicious_job_id, ASSET_ID, "{}", now, now),
            )

        self.assertIsNone(store.request_cancel(malicious_job_id))
        self.assertTrue(outside_report.is_file())
        self.assertEqual(outside_report.read_text(encoding="utf-8"), "keep-this-file")

    def test_cancel_during_inspection_stops_job_without_publishing_a_report(self):
        callbacks = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/source-chunk"):
                return httpx.Response(200, json={
                    "chunkIndex": 0, "sizeBytes": len(CHUNK),
                    "sha256": hashlib.sha256(CHUNK).hexdigest(),
                    "downloadUrl": "https://objects.example.com/chunk-0",
                })
            if request.url.host == "objects.example.com":
                return httpx.Response(200, content=CHUNK)
            if request.url.path.endswith("/result"):
                callbacks.append(json.loads(request.content.decode("utf-8")))
                return httpx.Response(200, json={"stored": True})
            return httpx.Response(404)

        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        job = store.claim_next()

        def cancelling_inspector(path: Path, timeout_seconds: int = 10, cancel_check=None):
            self.assertTrue(path.is_file())
            self.assertEqual(store.request_cancel(JOB_ID), "cancel_requested")
            self.assertTrue(cancel_check and cancel_check())
            raise MediaInspectionCancelled("cancelled during FFprobe")

        runner = ForensicsRunner(
            self.settings, store, inspector=cancelling_inspector,
            transport=httpx.MockTransport(handler),
        )
        runner.process(job)

        saved = store.get(JOB_ID)
        self.assertEqual(saved["status"], "cancelled")
        self.assertEqual(callbacks, [])
        self.assertFalse((self.data_dir / "work" / (JOB_ID + ".media")).exists())
        self.assertFalse((self.data_dir / "reports" / (JOB_ID + ".json")).exists())

    def test_failure_callback_retries_stop_when_job_is_cancelled(self):
        callback_calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            callback_calls.append(request)
            return httpx.Response(503)

        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.claim_next()
        self.assertEqual(store.request_cancel(JOB_ID), "cancel_requested")
        runner = ForensicsRunner(
            self.settings, store, inspector=fake_report,
            transport=httpx.MockTransport(handler),
        )
        runner._publish_failure(self.payload(), "media_inspection_failed")
        self.assertEqual(callback_calls, [])
        self.assertEqual(store.get(JOB_ID)["status"], "cancelled")

    def test_retrying_failure_callback_does_not_restore_callback_failed_after_cancel(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="callback_failed", stage="callback_failed",
                     error_code="media_inspection_failed")
        calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            self.assertEqual(store.request_cancel(JOB_ID), "cancelled")
            return httpx.Response(503)

        runner = ForensicsRunner(
            self.settings, store, inspector=fake_report,
            transport=httpx.MockTransport(handler),
        )
        result = runner.retry_callback(JOB_ID)

        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(store.get(JOB_ID)["status"], "cancelled")
        self.assertEqual(len(calls), 1)

    def test_retrying_report_callback_removes_report_if_cancelled_in_flight(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="callback_failed", stage="callback_failed",
                     error_code="result_callback_failed")
        source_fixture = self.data_dir / "source.media"
        source_fixture.write_bytes(CHUNK)
        report = fake_report(source_fixture)
        report["acquisition"] = {
            "verified_chunk_count": 1,
            "all_chunk_hashes_verified": True,
        }
        report_path = self.data_dir / "reports" / (JOB_ID + ".json")
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report), encoding="utf-8")
        calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            self.assertEqual(store.request_cancel(JOB_ID), "cancelled")
            return httpx.Response(503)

        runner = ForensicsRunner(
            self.settings, store, inspector=fake_report,
            transport=httpx.MockTransport(handler),
        )
        result = runner.retry_callback(JOB_ID)

        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(store.get(JOB_ID)["status"], "cancelled")
        self.assertFalse(report_path.exists())
        self.assertEqual(len(calls), 1)

    def test_cancel_callback_failed_job_removes_local_recovery_report(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="callback_failed", stage="callback_failed",
                     error_code="result_callback_failed")
        report_path = self.data_dir / "reports" / (JOB_ID + ".json")
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text("{}", encoding="utf-8")

        self.assertEqual(store.request_cancel(JOB_ID), "cancelled")
        self.assertTrue(store.is_cancelled(JOB_ID))
        self.assertEqual(store.get(JOB_ID)["status"], "cancelled")
        self.assertFalse(report_path.exists())

    def test_status_reports_cancel_requested_for_running_job(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.claim_next()
        self.assertEqual(store.request_cancel(JOB_ID), "cancel_requested")
        app = create_app(self.settings, start_worker=False)
        with TestClient(app) as client:
            response = client.get("/v1/jobs/" + JOB_ID,
                headers={"Authorization": "Bearer " + SECRET})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "cancel_requested")


    def test_callback_failed_report_is_removed_after_seven_day_default_window(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="callback_failed", stage="callback_failed", error_code="result_callback_failed")
        old = "2000-01-01T00:00:00+00:00"
        with store._connect() as db:
            db.execute("UPDATE jobs SET updated_at=? WHERE job_id=?", (old, JOB_ID))
        report_path = self.data_dir / "reports" / (JOB_ID + ".json")
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text("{}", encoding="utf-8")

        counts = store.cleanup_expired(report_retention_seconds=60, terminal_job_retention_seconds=3600)

        self.assertEqual(counts["callback_reports_expired"], 1)
        self.assertEqual(counts["terminal_jobs_pruned"], 0)
        self.assertEqual(store.get(JOB_ID)["status"], "callback_expired")
        self.assertEqual(store.get(JOB_ID)["error_code"], "callback_retention_expired")
        self.assertFalse(report_path.exists())

    def test_old_terminal_jobs_and_reports_are_pruned(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="completed", stage="completed")
        old = "2000-01-01T00:00:00+00:00"
        with store._connect() as db:
            db.execute("UPDATE jobs SET updated_at=? WHERE job_id=?", (old, JOB_ID))
        report_path = self.data_dir / "reports" / (JOB_ID + ".json")
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text("{}", encoding="utf-8")

        counts = store.cleanup_expired(report_retention_seconds=60, terminal_job_retention_seconds=60)

        self.assertEqual(counts["terminal_jobs_pruned"], 1)
        self.assertIsNone(store.get(JOB_ID))
        self.assertFalse(report_path.exists())

    def test_active_jobs_are_never_pruned_by_local_retention(self):
        store = JobStore(self.data_dir)
        store.enqueue(self.payload())
        store.update(JOB_ID, status="running", stage="inspecting")
        old = "2000-01-01T00:00:00+00:00"
        with store._connect() as db:
            db.execute("UPDATE jobs SET updated_at=? WHERE job_id=?", (old, JOB_ID))

        counts = store.cleanup_expired(report_retention_seconds=60, terminal_job_retention_seconds=60)

        self.assertEqual(counts["callback_reports_expired"], 0)
        self.assertEqual(counts["terminal_jobs_pruned"], 0)
        self.assertEqual(store.get(JOB_ID)["status"], "running")


if __name__ == "__main__":
    unittest.main()
