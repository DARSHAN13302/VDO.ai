from __future__ import annotations
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from analyze import MediaInspectionCancelled, inspect_media

LOG = logging.getLogger("vdoai.forensics")
JOB_ID_RE = re.compile(r"^forensics_[a-f0-9]{32}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
MAX_CHUNK_BYTES = 3 * 1024 * 1024
MAX_JOB_BYTES = 1536 * 1024 * 1024
DEFAULT_MAX_PENDING_JOBS = 100
DEFAULT_MAX_PENDING_BYTES = 10 * 1024 * 1024 * 1024
MAX_CHUNKS = (MAX_JOB_BYTES + MAX_CHUNK_BYTES - 1) // MAX_CHUNK_BYTES


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class Settings:
    shared_secret: str
    data_dir: Path = Path(os.environ.get("VDOAI_WORKER_DATA_DIR", "/tmp/vdoai-media-forensics"))
    max_chunk_bytes: int = MAX_CHUNK_BYTES
    ffprobe_timeout_seconds: int = 3600
    allowed_gateway_hosts: frozenset[str] = field(default_factory=lambda: frozenset(
        value.strip().lower()
        for value in os.environ.get("VDOAI_APPDEPLOY_API_HOSTS", "api-v2.appdeploy.ai").split(",")
        if value.strip()
    ))
    allowed_storage_suffixes: tuple[str, ...] = field(default_factory=lambda: tuple(
        value.strip().lower()
        for value in os.environ.get("VDOAI_STORAGE_HOST_SUFFIXES", ".amazonaws.com,.appdeploy.ai").split(",")
        if value.strip()
    ))
    poll_seconds: float = 0.5
    callback_attempts: int = 4
    report_retention_seconds: int = field(default_factory=lambda: max(3600, int(os.environ.get("VDOAI_CALLBACK_REPORT_RETENTION_SECONDS", str(7 * 86400)))))
    terminal_job_retention_seconds: int = field(default_factory=lambda: max(3600, int(os.environ.get("VDOAI_TERMINAL_JOB_RETENTION_SECONDS", str(30 * 86400)))))
    retention_interval_seconds: float = 3600.0
    max_pending_jobs: int = field(default_factory=lambda: max(1, int(os.environ.get("VDOAI_MAX_PENDING_JOBS", str(DEFAULT_MAX_PENDING_JOBS)))))
    max_pending_bytes: int = field(default_factory=lambda: max(MAX_JOB_BYTES, int(os.environ.get("VDOAI_MAX_PENDING_BYTES", str(DEFAULT_MAX_PENDING_BYTES)))))


class JobCreate(BaseModel):
    job_id: str = Field(pattern=r"^forensics_[a-f0-9]{32}$")
    asset_id: str = Field(pattern=r"^asset_[a-f0-9]{32}$")
    total_bytes: int = Field(gt=0, le=MAX_JOB_BYTES)
    chunk_bytes: int = Field(gt=0, le=MAX_CHUNK_BYTES)
    chunk_count: int = Field(gt=0, le=MAX_CHUNKS)
    chunk_sha256: list[str]
    source_gateway_url: str
    result_callback_url: str
    original_name: str = Field(min_length=1, max_length=180)
    mime_type: str = Field(min_length=3, max_length=120)

    def validate_manifest(self, settings: Settings) -> None:
        expected_count = (self.total_bytes + self.chunk_bytes - 1) // self.chunk_bytes
        if self.chunk_count != expected_count or len(self.chunk_sha256) != self.chunk_count:
            raise ValueError("Chunk manifest count does not match the declared media size.")
        if any(not SHA256_RE.fullmatch(value) for value in self.chunk_sha256):
            raise ValueError("Every chunk manifest entry must be a SHA-256 digest.")
        if self.chunk_bytes != settings.max_chunk_bytes:
            raise ValueError("The configured upload chunk size is not supported.")
        validate_gateway_url(self.source_gateway_url, settings.allowed_gateway_hosts)
        validate_gateway_url(self.result_callback_url, settings.allowed_gateway_hosts)


class QueueCapacityError(RuntimeError):
    """Raised when bounded queue admission limits would be exceeded."""


class JobStore:
    """SQLite-backed durable queue; production requires a persistent /data volume."""

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.database = self.data_dir / "jobs.sqlite3"
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=FULL")
        return connection

    def _initialize(self) -> None:
        with self._connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, payload_json TEXT NOT NULL,
                status TEXT NOT NULL, stage TEXT NOT NULL, progress_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
                cancel_requested INTEGER NOT NULL DEFAULT 0, error_code TEXT,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )""")
            db.execute("""UPDATE jobs SET status='queued',stage='queued',updated_at=?
                WHERE status IN ('running','downloading','inspecting')""", (utc_now(),))

    @staticmethod
    def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
        return dict(row) if row else None

    def enqueue(self, payload: dict[str, Any], *, max_pending_jobs: int = DEFAULT_MAX_PENDING_JOBS,
                max_pending_bytes: int = DEFAULT_MAX_PENDING_BYTES) -> tuple[dict[str, Any], bool]:
        job_id = payload.get("job_id")
        if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
            raise ValueError("Invalid job ID.")
        serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        now = utc_now()
        incoming_bytes = int(payload["total_bytes"])
        with self._connect() as db:
            # Serialize capacity checks and insertion so concurrent submitters cannot
            # all pass against the same stale queue snapshot.
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone()
            if row:
                if row["payload_json"] != serialized:
                    raise ValueError("Job ID already exists with different source metadata.")
                return self._row(row) or {}, False
            capacity = db.execute(
                "SELECT COUNT(*) AS job_count, COALESCE(SUM(total_bytes), 0) AS total_bytes "
                "FROM jobs WHERE status IN ('queued','running')"
            ).fetchone()
            pending_jobs = int(capacity["job_count"])
            pending_bytes = int(capacity["total_bytes"])
            if pending_jobs >= max_pending_jobs or pending_bytes + incoming_bytes > max_pending_bytes:
                raise QueueCapacityError("The worker queue is at capacity. Retry after pending jobs complete.")
            db.execute("""INSERT INTO jobs
                (job_id,asset_id,payload_json,status,stage,progress_bytes,total_bytes,attempts,created_at,updated_at)
                VALUES (?,?,?,'queued','queued',0,?,0,?,?)""",
                (job_id, payload["asset_id"], serialized, incoming_bytes, now, now))
            row = db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone()
            return self._row(row) or {}, True

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._connect() as db:
            return self._row(db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone())

    def claim_next(self) -> dict[str, Any] | None:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
            if not row:
                db.commit()
                return None
            db.execute("""UPDATE jobs SET status='running',stage='downloading',
                attempts=attempts+1,updated_at=? WHERE job_id=? AND status='queued'""",
                (utc_now(), row["job_id"]))
            claimed = db.execute("SELECT * FROM jobs WHERE job_id=?", (row["job_id"],)).fetchone()
            db.commit()
            return self._row(claimed)

    def update(self, job_id: str, *, status: str | None = None, stage: str | None = None,
               progress_bytes: int | None = None, error_code: str | None = None,
               clear_error: bool = False) -> None:
        assignments = ["updated_at=?"]
        values: list[Any] = [utc_now()]
        for column, value in (("status", status), ("stage", stage), ("progress_bytes", progress_bytes),
                              ("error_code", None if clear_error else error_code)):
            if value is not None or (column == "error_code" and clear_error):
                assignments.append(column + "=?")
                values.append(value)
        values.append(job_id)
        with self._connect() as db:
            db.execute("UPDATE jobs SET " + ",".join(assignments) + " WHERE job_id=?", values)

    def request_cancel(self, job_id: str) -> str | None:
        # Treat the route parameter as untrusted at the storage boundary too. A
        # path-like or malformed identifier must never reach report-file handling.
        if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
            return None
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT job_id,status FROM jobs WHERE job_id=?", (job_id,)).fetchone()
            if not row:
                db.commit()
                return None
            # Use the identifier read back from the queue row for the filesystem
            # operation, and fail closed if persisted state is malformed.
            stored_job_id = str(row["job_id"])
            if not JOB_ID_RE.fullmatch(stored_job_id):
                db.commit()
                LOG.error("Refusing report cleanup for a queue row with an invalid job identifier.")
                return None
            status = str(row["status"])
            if status == "queued":
                db.execute("UPDATE jobs SET status='cancelled',stage='cancelled',updated_at=? WHERE job_id=?",
                           (utc_now(), job_id))
                result = "cancelled"
            elif status == "callback_failed":
                db.execute("UPDATE jobs SET status='cancelled',stage='cancelled',updated_at=? WHERE job_id=?",
                           (utc_now(), job_id))
                result = "cancelled"
            elif status in {"completed", "failed", "cancelled", "expired", "callback_expired"}:
                result = status
            else:
                db.execute("UPDATE jobs SET cancel_requested=1,updated_at=? WHERE job_id=?",
                           (utc_now(), job_id))
                result = "cancel_requested"
            db.commit()
        if status == "callback_failed" and result == "cancelled":
            report_path = self.data_dir / "reports" / (stored_job_id + ".json")
            try:
                report_path.unlink(missing_ok=True)
            except OSError:
                LOG.warning("Could not remove cancelled callback report for job %s", job_id)
        return result

    def is_cancelled(self, job_id: str) -> bool:
        with self._connect() as db:
            row = db.execute("SELECT cancel_requested,status FROM jobs WHERE job_id=?", (job_id,)).fetchone()
            return bool(row and (row["cancel_requested"] or row["status"] == "cancelled"))

    def cleanup_expired(self, *, report_retention_seconds: int, terminal_job_retention_seconds: int,
                        now: datetime | None = None) -> dict[str, int]:
        """Bound local report and queue retention without removing active work."""
        current = now or datetime.now(timezone.utc)
        report_cutoff = (current - timedelta(seconds=report_retention_seconds)).isoformat()
        terminal_cutoff = (current - timedelta(seconds=terminal_job_retention_seconds)).isoformat()
        callback_expired: list[str] = []
        terminal_pruned: list[str] = []
        with self._connect() as db:
            rows = db.execute(
                "SELECT job_id FROM jobs WHERE status='callback_failed' AND updated_at < ?",
                (report_cutoff,),
            ).fetchall()
            callback_expired = [str(row["job_id"]) for row in rows]
            for job_id in callback_expired:
                db.execute(
                    "UPDATE jobs SET status='callback_expired',stage='callback_expired',"
                    "error_code='callback_retention_expired',updated_at=? WHERE job_id=? AND status='callback_failed'",
                    (current.isoformat(), job_id),
                )
            rows = db.execute(
                "SELECT job_id FROM jobs WHERE status IN ('completed','failed','cancelled','expired','callback_expired') AND updated_at < ?",
                (terminal_cutoff,),
            ).fetchall()
            terminal_pruned = [str(row["job_id"]) for row in rows]
            if terminal_pruned:
                db.executemany("DELETE FROM jobs WHERE job_id=?", [(job_id,) for job_id in terminal_pruned])
        for job_id in callback_expired + terminal_pruned:
            report_path = self.data_dir / "reports" / (job_id + ".json")
            try:
                report_path.unlink(missing_ok=True)
            except OSError:
                LOG.warning("Could not remove expired local report for job %s", job_id)
        return {"callback_reports_expired": len(callback_expired), "terminal_jobs_pruned": len(terminal_pruned)}

    def ping(self) -> None:
        """Verify that the durable queue database is readable."""
        with self._connect() as db:
            db.execute("SELECT COUNT(*) FROM jobs").fetchone()

    def queue_metrics(self, *, now: datetime | None = None) -> dict[str, Any]:
        """Return aggregate queue statistics without exposing job IDs or payloads."""
        current = now or datetime.now(timezone.utc)
        with self._connect() as db:
            rows = db.execute(
                "SELECT status, COUNT(*) AS job_count, COALESCE(SUM(total_bytes), 0) AS total_bytes "
                "FROM jobs GROUP BY status"
            ).fetchall()
            oldest = db.execute(
                "SELECT created_at FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1"
            ).fetchone()
        counts = {str(row["status"]): int(row["job_count"]) for row in rows}
        bytes_by_status = {str(row["status"]): int(row["total_bytes"]) for row in rows}
        oldest_age: int | None = None
        if oldest:
            created_at = datetime.fromisoformat(str(oldest["created_at"]))
            if created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=timezone.utc)
            oldest_age = max(0, int((current - created_at).total_seconds()))
        queued_jobs = counts.get("queued", 0)
        active_jobs = counts.get("running", 0)
        queued_bytes = bytes_by_status.get("queued", 0)
        active_bytes = bytes_by_status.get("running", 0)
        return {
            "jobs_total": sum(counts.values()),
            "queue_depth": queued_jobs,
            "active_jobs": active_jobs,
            "pending_jobs": queued_jobs + active_jobs,
            "status_counts": counts,
            "queued_bytes": queued_bytes,
            "active_bytes": active_bytes,
            "pending_bytes": queued_bytes + active_bytes,
            "oldest_queued_age_seconds": oldest_age,
        }


def validate_gateway_url(value: str, allowed_hosts: frozenset[str]) -> str:
    parts = urlsplit(value)
    host = (parts.hostname or "").lower()
    if (parts.scheme != "https" or not host or parts.username is not None or parts.password is not None
        or parts.port not in (None, 443) or parts.query or parts.fragment or host not in allowed_hosts):
        raise ValueError("Gateway URL must be HTTPS on an approved AppDeploy API host.")
    return value


def validate_download_url(value: str, allowed_suffixes: tuple[str, ...]) -> str:
    parts = urlsplit(value)
    host = (parts.hostname or "").lower()
    if (parts.scheme != "https" or not host or parts.username is not None or parts.password is not None
        or parts.port not in (None, 443) or parts.fragment or host == "localhost"
        or host.endswith((".localhost", ".local", ".internal"))):
        raise ValueError("Storage download URL is not an approved HTTPS URL.")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise ValueError("IP-literal storage URLs are not allowed.")
    if not any(host.endswith(suffix) for suffix in allowed_suffixes):
        raise ValueError("Storage download host is not on the allowlist.")
    return value


def _auth_header_matches(value: str | None, secret: str) -> bool:
    return bool(value and secret and hmac.compare_digest(value.strip(), "Bearer " + secret))


def _source_filename(job_id: str) -> str:
    if not JOB_ID_RE.fullmatch(job_id):
        raise ValueError("Invalid job ID.")
    return job_id + ".media"


class ForensicsRunner:
    def __init__(self, settings: Settings, store: JobStore,
                 inspector: Callable[..., dict[str, Any]] = inspect_media,
                 transport: httpx.BaseTransport | None = None):
        self.settings = settings
        self.store = store
        self.inspector = inspector
        self.transport = transport

    def _client(self) -> httpx.Client:
        return httpx.Client(timeout=httpx.Timeout(connect=15, read=180, write=30, pool=30),
                            follow_redirects=False, transport=self.transport)

    def _download(self, payload: dict[str, Any], output_path: Path) -> tuple[str, int]:
        digest = hashlib.sha256()
        bytes_written = 0
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.unlink(missing_ok=True)
        with self._client() as client, output_path.open("xb") as output:
            for index in range(payload["chunk_count"]):
                if self.store.is_cancelled(payload["job_id"]):
                    raise RuntimeError("cancelled")
                gateway = client.get(payload["source_gateway_url"],
                    params={"jobId": payload["job_id"], "chunkIndex": str(index)},
                    headers={"Authorization": "Bearer " + self.settings.shared_secret})
                gateway.raise_for_status()
                manifest = gateway.json()
                if manifest.get("chunkIndex") != index:
                    raise ValueError("source_manifest_index_mismatch")
                expected_size = min(payload["chunk_bytes"],
                    payload["total_bytes"] - index * payload["chunk_bytes"])
                if manifest.get("sizeBytes") != expected_size:
                    raise ValueError("source_manifest_size_mismatch")
                expected_sha = payload["chunk_sha256"][index]
                if manifest.get("sha256") != expected_sha:
                    raise ValueError("source_manifest_hash_mismatch")
                download_url = validate_download_url(str(manifest.get("downloadUrl") or ""),
                    self.settings.allowed_storage_suffixes)
                response = client.get(download_url)
                response.raise_for_status()
                chunk = response.content  # bounded to one authenticated 3 MiB object
                if len(chunk) != expected_size:
                    raise ValueError("source_chunk_size_mismatch")
                if not hmac.compare_digest(hashlib.sha256(chunk).hexdigest(), expected_sha):
                    raise ValueError("source_chunk_hash_mismatch")
                output.write(chunk)
                digest.update(chunk)
                bytes_written += len(chunk)
                self.store.update(payload["job_id"], status="running", stage="downloading",
                    progress_bytes=bytes_written, clear_error=True)
        if bytes_written != payload["total_bytes"]:
            raise ValueError("source_total_size_mismatch")
        return digest.hexdigest(), bytes_written

    def _callback(self, client: httpx.Client, payload: dict[str, Any], body: dict[str, Any]) -> None:
        last_error: Exception | None = None
        for attempt in range(self.settings.callback_attempts):
            if self.store.is_cancelled(payload["job_id"]):
                raise MediaInspectionCancelled("Media inspection was cancelled.")
            try:
                response = client.post(payload["result_callback_url"], json=body,
                    headers={"Authorization": "Bearer " + self.settings.shared_secret})
                response.raise_for_status()
                return
            except Exception as exc:
                last_error = exc
                if attempt + 1 < self.settings.callback_attempts:
                    time.sleep(min(2 ** attempt, 8))
        raise RuntimeError("result_callback_failed") from last_error

    def process(self, job: dict[str, Any]) -> None:
        payload = json.loads(job["payload_json"])
        job_id = payload["job_id"]
        input_path = self.settings.data_dir / "work" / _source_filename(job_id)
        report_path = self.settings.data_dir / "reports" / (job_id + ".json")
        input_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        input_path.unlink(missing_ok=True)
        report_path.unlink(missing_ok=True)
        try:
            source_sha, total_bytes = self._download(payload, input_path)
            if self.store.is_cancelled(job_id):
                raise RuntimeError("cancelled")
            self.store.update(job_id, status="running", stage="inspecting", progress_bytes=total_bytes)
            cancel_check = lambda: self.store.is_cancelled(job_id)
            report = self.inspector(
                input_path,
                timeout_seconds=self.settings.ffprobe_timeout_seconds,
                cancel_check=cancel_check,
            )
            if cancel_check():
                raise MediaInspectionCancelled("Media inspection was cancelled.")
            input_info = report.get("input") if isinstance(report, dict) else None
            if not isinstance(input_info, dict):
                raise ValueError("ffprobe_report_missing_input")
            if not hmac.compare_digest(str(input_info.get("sha256") or ""), source_sha):
                raise ValueError("source_hash_changed_before_inspection")
            if input_info.get("size_bytes") != total_bytes:
                raise ValueError("ffprobe_report_size_mismatch")
            if report.get("integrity_check", {}).get("stable_during_inspection") is not True:
                raise ValueError("source_changed_during_inspection")
            report["acquisition"] = {
                "method": "authenticated_chunk_gateway", "asset_id": payload["asset_id"],
                "source_sha256": source_sha, "source_bytes": total_bytes,
                "chunk_count": payload["chunk_count"], "verified_chunk_count": payload["chunk_count"],
                "all_chunk_hashes_verified": True, "downloaded_at": utc_now(),
            }
            report["chain_of_custody"] = {
                "record_type": "application_maintained_event_log",
                "events": [
                    {"event": "worker_received_job", "at": job["created_at"]},
                    {"event": "source_chunks_downloaded_and_hash_verified", "at": utc_now()},
                    {"event": "ffprobe_inspection_completed", "at": utc_now()},
                ],
                "limitation": ("This is an application-maintained event record, not a certified "
                               "or independently tamper-proof forensic chain of custody."),
            }
            serialized = json.dumps(report, ensure_ascii=False, separators=(",", ":"))
            if len(serialized.encode("utf-8")) > 4 * 1024 * 1024:
                raise ValueError("report_size_limit_exceeded")
            if cancel_check():
                raise MediaInspectionCancelled("Media inspection was cancelled.")
            report_path.write_text(serialized, encoding="utf-8")
            self.store.update(job_id, status="running", stage="publishing", progress_bytes=total_bytes)
            try:
                if cancel_check():
                    raise MediaInspectionCancelled("Media inspection was cancelled.")
                with self._client() as client:
                    self._callback(client, payload, {
                        "jobId": job_id, "status": "completed", "sourceSha256": source_sha,
                        "sourceBytes": total_bytes, "verifiedChunkCount": payload["chunk_count"],
                        "report": report,
                    })
            except MediaInspectionCancelled:
                raise
            except Exception:
                if self.store.is_cancelled(job_id):
                    self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                    report_path.unlink(missing_ok=True)
                    return
                # Preserve the completed report so callback delivery can be retried
                # without downloading or inspecting the source a second time.
                self.store.update(
                    job_id, status="callback_failed", stage="callback_failed",
                    progress_bytes=total_bytes, error_code="result_callback_failed",
                )
                return
            if self.store.is_cancelled(job_id):
                self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                report_path.unlink(missing_ok=True)
                return
            self.store.update(job_id, status="completed", stage="completed",
                              progress_bytes=total_bytes, clear_error=True)
            report_path.unlink(missing_ok=True)
        except MediaInspectionCancelled:
            self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
            report_path.unlink(missing_ok=True)
        except RuntimeError as exc:
            if str(exc) == "cancelled" or self.store.is_cancelled(job_id):
                self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                report_path.unlink(missing_ok=True)
            else:
                # Never publish raw tool exception text, filesystem paths or subprocess details.
                self._publish_failure(payload, "media_inspection_failed")
        except Exception as exc:
            if self.store.is_cancelled(job_id):
                self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                report_path.unlink(missing_ok=True)
                return
            code = str(exc) if str(exc) in {
                "source_manifest_index_mismatch", "source_manifest_size_mismatch",
                "source_manifest_hash_mismatch", "source_chunk_size_mismatch",
                "source_chunk_hash_mismatch", "source_total_size_mismatch",
                "source_hash_changed_before_inspection", "ffprobe_report_size_mismatch",
                "source_changed_during_inspection", "report_size_limit_exceeded",
            } else "media_inspection_failed"
            LOG.warning("Forensics job %s failed with %s", job_id, code)
            self._publish_failure(payload, code)
        finally:
            input_path.unlink(missing_ok=True)

    def retry_callback(self, job_id: str) -> dict[str, Any]:
        row = self.store.get(job_id)
        if not row:
            raise KeyError("job_not_found")
        if row["status"] != "callback_failed" or self.store.is_cancelled(job_id):
            return {"job_id": job_id, "status": row["status"], "retried": False}
        payload = json.loads(row["payload_json"])
        report_path = self.settings.data_dir / "reports" / (job_id + ".json")
        if not report_path.is_file():
            # Inspection failed before a report existed. Retry the failure callback,
            # preserving its original sanitized code instead of leaving the AppDeploy job queued.
            error_code = str(row.get("error_code") or "media_inspection_failed")
            if not re.fullmatch(r"[a-z0-9_]{1,80}", error_code):
                error_code = "media_inspection_failed"
            try:
                with self._client() as client:
                    self._callback(client, payload, {
                        "jobId": job_id,
                        "status": "failed",
                        "errorCode": error_code,
                    })
                if self.store.is_cancelled(job_id):
                    self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                    return {"job_id": job_id, "status": "cancelled", "retried": False}
                self.store.update(
                    job_id, status="failed", stage="failed", error_code=error_code,
                )
                return {"job_id": job_id, "status": "failed", "retried": True, "error_code": error_code}
            except Exception:
                if self.store.is_cancelled(job_id):
                    self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                    return {"job_id": job_id, "status": "cancelled", "retried": False}
                self.store.update(
                    job_id, status="callback_failed", stage="callback_failed",
                    error_code=error_code,
                )
                return {"job_id": job_id, "status": "callback_failed", "retried": True}
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
            input_info = report.get("input") if isinstance(report, dict) else None
            acquisition = report.get("acquisition") if isinstance(report, dict) else None
            if not isinstance(input_info, dict) or not isinstance(acquisition, dict):
                raise ValueError("callback_report_invalid")
            source_sha = str(input_info.get("sha256") or "")
            source_bytes = int(input_info.get("size_bytes") or 0)
            verified_chunks = int(acquisition.get("verified_chunk_count") or 0)
            if (not SHA256_RE.fullmatch(source_sha)
                or source_bytes != payload["total_bytes"]
                or verified_chunks != payload["chunk_count"]
                or acquisition.get("all_chunk_hashes_verified") is not True):
                raise ValueError("callback_report_integrity_invalid")
            if self.store.is_cancelled(job_id):
                report_path.unlink(missing_ok=True)
                return {"job_id": job_id, "status": "cancelled", "retried": False}
            with self._client() as client:
                self._callback(client, payload, {
                    "jobId": job_id,
                    "status": "completed",
                    "sourceSha256": source_sha,
                    "sourceBytes": source_bytes,
                    "verifiedChunkCount": verified_chunks,
                    "report": report,
                })
            if self.store.is_cancelled(job_id):
                report_path.unlink(missing_ok=True)
                return {"job_id": job_id, "status": "cancelled", "retried": False}
            self.store.update(
                job_id, status="completed", stage="completed",
                progress_bytes=source_bytes, clear_error=True,
            )
            report_path.unlink(missing_ok=True)
            return {"job_id": job_id, "status": "completed", "retried": True}
        except Exception:
            if self.store.is_cancelled(job_id):
                report_path.unlink(missing_ok=True)
                self.store.update(job_id, status="cancelled", stage="cancelled", clear_error=True)
                return {"job_id": job_id, "status": "cancelled", "retried": False}
            self.store.update(
                job_id, status="callback_failed", stage="callback_failed",
                error_code="result_callback_failed",
            )
            return {"job_id": job_id, "status": "callback_failed", "retried": True}

    def _publish_failure(self, payload: dict[str, Any], error_code: str) -> None:
        try:
            with self._client() as client:
                self._callback(client, payload, {
                    "jobId": payload["job_id"], "status": "failed", "errorCode": error_code,
                })
            self.store.update(payload["job_id"], status="failed", stage="failed", error_code=error_code)
        except Exception:
            if self.store.is_cancelled(payload["job_id"]):
                self.store.update(
                    payload["job_id"], status="cancelled", stage="cancelled", clear_error=True,
                )
            else:
                self.store.update(payload["job_id"], status="callback_failed",
                                  stage="callback_failed", error_code=error_code)


def _worker_loop(stop: threading.Event, store: JobStore, runner: ForensicsRunner,
                 poll_seconds: float) -> None:
    retry_delay = 0.5
    while not stop.is_set():
        try:
            job = store.claim_next()
            if job is None:
                retry_delay = 0.5
                stop.wait(poll_seconds)
                continue
            try:
                runner.process(job)
            except Exception:
                job_id = str(job.get("job_id") or "")
                LOG.exception("Unexpected worker failure while processing job %s", job_id or "unknown")
                try:
                    payload = json.loads(job.get("payload_json") or "{}")
                    if not isinstance(payload, dict) or payload.get("job_id") != job_id:
                        raise ValueError("job_payload_invalid")
                    runner._publish_failure(payload, "worker_internal_error")
                except Exception:
                    LOG.exception("Could not publish sanitized failure for job %s", job_id or "unknown")
                    if job_id:
                        try:
                            store.update(
                                job_id, status="callback_failed", stage="callback_failed",
                                error_code="worker_internal_error",
                            )
                        except Exception:
                            LOG.exception("Could not persist failure state for job %s", job_id)
            retry_delay = 0.5
        except Exception:
            LOG.exception("Worker queue poll failed; retrying in %.1f seconds", retry_delay)
            stop.wait(retry_delay)
            retry_delay = min(retry_delay * 2, 30.0)


def _retention_loop(stop: threading.Event, store: JobStore, settings: Settings) -> None:
    while not stop.is_set():
        try:
            counts = store.cleanup_expired(
                report_retention_seconds=settings.report_retention_seconds,
                terminal_job_retention_seconds=settings.terminal_job_retention_seconds,
            )
            if counts["callback_reports_expired"] or counts["terminal_jobs_pruned"]:
                LOG.info("Local retention sweep completed: %s", counts)
        except Exception:
            LOG.exception("Local retention sweep failed; it will retry on the next interval")
        stop.wait(settings.retention_interval_seconds)


def create_app(settings: Settings | None = None, *, inspector: Callable[..., dict[str, Any]] = inspect_media,
               transport: httpx.BaseTransport | None = None, start_worker: bool = True) -> FastAPI:
    configuration = settings or Settings(shared_secret=os.environ.get("VDOAI_WORKER_SHARED_SECRET", ""))
    store = JobStore(configuration.data_dir)
    runner = ForensicsRunner(configuration, store, inspector=inspector, transport=transport)
    stop = threading.Event()
    thread: threading.Thread | None = None
    retention_thread: threading.Thread | None = None
    started_at = time.monotonic()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        nonlocal thread, retention_thread
        if start_worker:
            thread = threading.Thread(target=_worker_loop,
                args=(stop, store, runner, configuration.poll_seconds),
                daemon=True, name="vdoai-forensics-queue")
            retention_thread = threading.Thread(target=_retention_loop,
                args=(stop, store, configuration),
                daemon=True, name="vdoai-forensics-retention")
            thread.start()
            retention_thread.start()
        yield
        stop.set()
        if thread:
            thread.join(timeout=10)
        if retention_thread:
            retention_thread.join(timeout=10)

    app = FastAPI(title="VDO.ai Media Forensics Worker", version="1.0.0",
        docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.job_store = store
    app.state.runner = runner

    def require_worker_token(value: str | None) -> None:
        if len(configuration.shared_secret) < 32:
            raise HTTPException(status_code=503, detail="Worker authentication is not configured.")
        if not _auth_header_matches(value, configuration.shared_secret):
            raise HTTPException(status_code=401, detail="Unauthorized.")

    @app.get("/healthz")
    async def health() -> dict[str, str]:
        return {"status": "ok", "service": "vdoai-media-forensics"}

    @app.get("/readyz")
    async def ready() -> dict[str, Any]:
        checks = {
            "authentication": len(configuration.shared_secret) >= 32,
            "ffprobe": shutil.which("ffprobe") is not None,
            "worker": bool(thread and thread.is_alive()),
            "database": False,
            "storage": False,
        }
        try:
            store.ping()
            checks["database"] = True
        except Exception:
            LOG.warning("Worker readiness check: queue database unavailable")
        try:
            for directory in (
                configuration.data_dir,
                configuration.data_dir / "work",
                configuration.data_dir / "reports",
            ):
                directory.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryFile(dir=directory):
                    pass
            checks["storage"] = True
        except OSError:
            LOG.warning("Worker readiness check: persistent storage is not writable")
        ready_state = all(checks.values())
        result = {"status": "ready" if ready_state else "not_ready", "queue": "sqlite", "checks": checks}
        if not ready_state:
            raise HTTPException(status_code=503, detail=result)
        return result

    @app.get("/v1/metrics")
    async def metrics(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        require_worker_token(authorization)
        try:
            queue = store.queue_metrics()
            disk = shutil.disk_usage(configuration.data_dir)
        except Exception as exc:
            LOG.warning("Worker metrics are unavailable: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="Worker metrics are temporarily unavailable.") from exc
        return {
            "queue": {
                **queue,
                "max_pending_jobs": configuration.max_pending_jobs,
                "max_pending_bytes": configuration.max_pending_bytes,
            },
            "storage": {
                "total_bytes": disk.total,
                "used_bytes": disk.used,
                "free_bytes": disk.free,
            },
            "uptime_seconds": max(0, int(time.monotonic() - started_at)),
        }

    @app.post("/v1/jobs", status_code=202)
    async def submit_job(request: JobCreate, authorization: str | None = Header(default=None)):
        require_worker_token(authorization)
        try:
            request.validate_manifest(configuration)
            row, created = store.enqueue(
                request.model_dump(),
                max_pending_jobs=configuration.max_pending_jobs,
                max_pending_bytes=configuration.max_pending_bytes,
            )
        except QueueCapacityError as exc:
            raise HTTPException(
                status_code=429,
                detail="Worker queue is at capacity. Retry after pending jobs complete.",
                headers={"Retry-After": "30"},
            ) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"job_id": request.job_id, "status": row["status"], "created": created}

    @app.get("/v1/jobs/{job_id}")
    async def get_job(job_id: str, authorization: str | None = Header(default=None)):
        require_worker_token(authorization)
        if not JOB_ID_RE.fullmatch(job_id):
            raise HTTPException(status_code=404, detail="Job not found.")
        row = store.get(job_id)
        if not row:
            raise HTTPException(status_code=404, detail="Job not found.")
        return {
            "job_id": job_id, "asset_id": row["asset_id"],
            "status": "cancel_requested" if row["cancel_requested"] else row["status"],
            "stage": row["stage"], "progress_bytes": row["progress_bytes"],
            "total_bytes": row["total_bytes"], "error_code": row["error_code"],
            "updated_at": row["updated_at"],
        }

    @app.post("/v1/jobs/{job_id}/retry-callback")
    async def retry_callback(job_id: str, authorization: str | None = Header(default=None)):
        require_worker_token(authorization)
        if not JOB_ID_RE.fullmatch(job_id):
            raise HTTPException(status_code=404, detail="Job not found.")
        try:
            return runner.retry_callback(job_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Job not found.") from exc

    @app.delete("/v1/jobs/{job_id}")
    async def cancel_job(job_id: str, authorization: str | None = Header(default=None)):
        require_worker_token(authorization)
        if not JOB_ID_RE.fullmatch(job_id):
            raise HTTPException(status_code=404, detail="Job not found.")
        result = store.request_cancel(job_id)
        if result is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        return {"job_id": job_id, "status": result}

    return app


app = create_app()
