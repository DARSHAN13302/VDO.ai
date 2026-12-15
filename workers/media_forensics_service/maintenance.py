#!/usr/bin/env python3
"""Consistent backup, verification and non-destructive restore for VDO.ai worker state.

The bundle contains a SQLite online-backup snapshot and callback-recovery JSON
reports. Temporary media under /data/work is deliberately excluded.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

FORMAT_NAME = "vdoai-worker-state-backup"
FORMAT_VERSION = 1
DATABASE_NAME = "jobs.sqlite3"
MANIFEST_NAME = "manifest.json"
REPORT_NAME_RE = re.compile(r"^forensics_[a-f0-9]{32}\.json$")
REQUIRED_JOB_COLUMNS = {
    "job_id", "asset_id", "payload_json", "status", "stage",
    "progress_bytes", "total_bytes", "attempts", "cancel_requested",
    "error_code", "created_at", "updated_at",
}
MAX_ARCHIVE_FILES = 10_002
MAX_ARCHIVE_UNPACKED_BYTES = 1024 * 1024 * 1024
MAX_MANIFEST_BYTES = 2 * 1024 * 1024


class BackupError(RuntimeError):
    """Raised when worker state cannot be backed up or safely restored."""


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _read_database_metadata(path: Path, *, immutable: bool = False) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        raise BackupError(f"Required queue database is missing or unsafe: {path}")
    # Immutable reads are for completed standalone snapshots only. The live source
    # must remain WAL-aware so SQLite's online backup sees committed WAL transactions.
    uri = path.resolve().as_uri() + ("?mode=ro&immutable=1" if immutable else "?mode=ro")
    try:
        with sqlite3.connect(uri, uri=True, timeout=30) as db:
            db.execute("PRAGMA busy_timeout=30000")
            integrity = str(db.execute("PRAGMA integrity_check").fetchone()[0])
            if integrity.lower() != "ok":
                raise BackupError(f"SQLite integrity check failed: {integrity[:300]}")
            table = db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='jobs'"
            ).fetchone()
            if not table:
                raise BackupError("Queue database does not contain the jobs table.")
            columns = {
                str(row[1]) for row in db.execute("PRAGMA table_info(jobs)").fetchall()
            }
            missing = sorted(REQUIRED_JOB_COLUMNS - columns)
            if missing:
                raise BackupError("Queue database schema is missing required columns: " + ", ".join(missing))
            count = int(db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0])
    except sqlite3.Error as exc:
        raise BackupError(f"Cannot validate queue database: {exc}") from exc
    return {"integrity_check": "ok", "job_count": count, "sha256": _sha256(path)}


def _snapshot_database(source: Path, destination: Path) -> dict[str, Any]:
    if not source.is_file() or source.is_symlink():
        raise BackupError(f"Queue database not found: {source}")
    src_uri = source.resolve().as_uri() + "?mode=ro"
    try:
        with sqlite3.connect(src_uri, uri=True, timeout=30) as src:
            src.execute("PRAGMA busy_timeout=30000")
            with sqlite3.connect(destination, timeout=30) as dst:
                src.backup(dst, pages=256, sleep=0.05)
                dst.commit()
    except sqlite3.Error as exc:
        raise BackupError(f"SQLite online backup failed: {exc}") from exc
    os.chmod(destination, 0o600)
    return _read_database_metadata(destination, immutable=True)


def _copy_reports(source_dir: Path, destination_dir: Path) -> list[dict[str, Any]]:
    if not source_dir.exists():
        destination_dir.mkdir(parents=True, exist_ok=True)
        return []
    if source_dir.is_symlink() or not source_dir.is_dir():
        raise BackupError("The reports path must be a real directory, not a symlink.")
    destination_dir.mkdir(parents=True, exist_ok=True)
    records: list[dict[str, Any]] = []
    for source in sorted(source_dir.iterdir()):
        if not REPORT_NAME_RE.fullmatch(source.name):
            raise BackupError(f"Unexpected file in reports directory: {source.name!r}")
        if source.is_symlink() or not source.is_file():
            raise BackupError(f"Report is not a regular file: {source.name!r}")
        before = source.stat()
        target = destination_dir / source.name
        shutil.copyfile(source, target)
        after = source.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            target.unlink(missing_ok=True)
            raise BackupError(f"Report changed while being backed up: {source.name!r}")
        os.chmod(target, 0o600)
        records.append({
            "path": f"reports/{source.name}",
            "size_bytes": target.stat().st_size,
            "sha256": _sha256(target),
        })
    return records


def _write_manifest(path: Path, payload: dict[str, Any]) -> None:
    encoded = json.dumps(payload, sort_keys=True, indent=2).encode("utf-8") + b"\n"
    if len(encoded) > MAX_MANIFEST_BYTES:
        raise BackupError("Backup manifest exceeds the configured safety limit.")
    path.write_bytes(encoded)
    os.chmod(path, 0o600)


def create_backup(data_dir: Path, output: Path) -> dict[str, Any]:
    root = data_dir.resolve()
    database = root / DATABASE_NAME
    output = output.expanduser().absolute()
    if output.resolve() == database.resolve():
        raise BackupError("Backup archive cannot overwrite the live queue database.")
    try:
        output.resolve().relative_to(root)
    except ValueError:
        pass
    else:
        raise BackupError("Backup destination must be outside the worker data directory.")
    if output.suffixes[-2:] != [".tar", ".gz"]:
        raise BackupError("Backup output must use the .tar.gz extension.")
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.is_symlink():
        raise BackupError("Refusing to replace a symlink as the backup destination.")
    if output.exists():
        raise BackupError("Backup destination already exists; choose a new filename to preserve prior backups.")

    with tempfile.TemporaryDirectory(prefix=".vdoai-backup-stage-", dir=output.parent) as stage_name:
        stage = Path(stage_name)
        snapshot = stage / DATABASE_NAME
        db_meta = _snapshot_database(database, snapshot)
        reports = _copy_reports(root / "reports", stage / "reports")
        manifest = {
            "format": FORMAT_NAME,
            "format_version": FORMAT_VERSION,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "database": db_meta,
            "reports": reports,
            "excluded_paths": ["work/ (transient media and active scratch files)"],
            "restore_note": "Restoring this worker state does not restore provider media or AppDeploy records.",
        }
        _write_manifest(stage / MANIFEST_NAME, manifest)

        fd, temporary_name = tempfile.mkstemp(prefix=".vdoai-backup-", suffix=".tmp", dir=output.parent)
        os.close(fd)
        temporary = Path(temporary_name)
        try:
            with tarfile.open(temporary, mode="w:gz", compresslevel=6) as archive:
                archive.add(snapshot, arcname=DATABASE_NAME, recursive=False)
                archive.add(stage / MANIFEST_NAME, arcname=MANIFEST_NAME, recursive=False)
                for record in reports:
                    report_path = stage / record["path"]
                    archive.add(report_path, arcname=record["path"], recursive=False)
            os.chmod(temporary, 0o600)
            verified = verify_backup(temporary)
            with temporary.open("rb") as archive_file:
                os.fsync(archive_file.fileno())
            os.replace(temporary, output)
            try:
                directory_fd = os.open(output.parent, os.O_RDONLY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
            except OSError:
                pass
            return {
                "backup": str(output),
                "archive_bytes": output.stat().st_size,
                "job_count": verified["job_count"],
                "report_count": verified["report_count"],
                "integrity_check": "ok",
            }
        finally:
            temporary.unlink(missing_ok=True)


def _safe_member_name(name: str) -> str:
    if "\\" in name or name.startswith("/"):
        raise BackupError("Backup archive contains an unsafe path.")
    raw_parts = name.split("/")
    if any(part in ("", ".", "..") for part in raw_parts):
        raise BackupError("Backup archive contains an unsafe path.")
    parsed = PurePosixPath(name)
    normalized = parsed.as_posix()
    if normalized not in (DATABASE_NAME, MANIFEST_NAME):
        if len(parsed.parts) != 2 or parsed.parts[0] != "reports":
            raise BackupError(f"Unexpected path in backup archive: {normalized!r}")
        if not REPORT_NAME_RE.fullmatch(parsed.parts[1]):
            raise BackupError("Backup archive contains an invalid report filename.")
    return normalized


def _unpack_and_validate(archive_path: Path, parent: Path) -> tuple[Path, dict[str, Any]]:
    archive_path = archive_path.expanduser().absolute()
    if archive_path.is_symlink() or not archive_path.is_file():
        raise BackupError("Backup archive does not exist or is not a regular file.")
    archive_path = archive_path.resolve()
    stage = Path(tempfile.mkdtemp(prefix=".vdoai-restore-stage-", dir=parent))
    try:
        try:
            with tarfile.open(archive_path, mode="r:gz") as archive:
                members = archive.getmembers()
                if not members or len(members) > MAX_ARCHIVE_FILES:
                    raise BackupError("Backup archive has an invalid number of files.")
                seen: set[str] = set()
                total_bytes = 0
                regular_members: list[tuple[tarfile.TarInfo, str]] = []
                for member in members:
                    name = _safe_member_name(member.name)
                    if name in seen:
                        raise BackupError(f"Backup archive contains duplicate path: {name!r}")
                    seen.add(name)
                    if not member.isfile() or member.issym() or member.islnk():
                        raise BackupError("Backup archive may contain regular files only.")
                    if member.size < 0:
                        raise BackupError("Backup archive contains an invalid file size.")
                    total_bytes += member.size
                    if total_bytes > MAX_ARCHIVE_UNPACKED_BYTES:
                        raise BackupError("Backup archive exceeds the unpacked-size safety limit.")
                    regular_members.append((member, name))
                if DATABASE_NAME not in seen or MANIFEST_NAME not in seen:
                    raise BackupError("Backup archive is missing its database or manifest.")

                for member, name in regular_members:
                    target = stage.joinpath(*PurePosixPath(name).parts)
                    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    source = archive.extractfile(member)
                    if source is None:
                        raise BackupError(f"Cannot read backup member: {name}")
                    with source, target.open("xb") as destination:
                        shutil.copyfileobj(source, destination, length=1024 * 1024)
                    if target.stat().st_size != member.size:
                        raise BackupError(f"Backup member size mismatch: {name}")
                    os.chmod(target, 0o600)
        except (tarfile.TarError, OSError) as exc:
            raise BackupError(f"Cannot read backup archive: {exc}") from exc

        manifest_path = stage / MANIFEST_NAME
        if manifest_path.stat().st_size > MAX_MANIFEST_BYTES:
            raise BackupError("Backup manifest exceeds the configured safety limit.")
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise BackupError("Backup manifest is not valid UTF-8 JSON.") from exc
        if manifest.get("format") != FORMAT_NAME or manifest.get("format_version") != FORMAT_VERSION:
            raise BackupError("Unsupported VDO.ai backup format or version.")
        db_meta = manifest.get("database")
        if not isinstance(db_meta, dict):
            raise BackupError("Backup manifest has no database metadata.")
        verified_db = _read_database_metadata(stage / DATABASE_NAME, immutable=True)
        if verified_db["sha256"] != db_meta.get("sha256"):
            raise BackupError("Queue database SHA-256 does not match the backup manifest.")
        if verified_db["job_count"] != db_meta.get("job_count"):
            raise BackupError("Queue database job count does not match the backup manifest.")
        report_records = manifest.get("reports")
        if not isinstance(report_records, list):
            raise BackupError("Backup manifest report list is invalid.")
        expected_reports: set[str] = set()
        for record in report_records:
            if not isinstance(record, dict) or not isinstance(record.get("path"), str):
                raise BackupError("Backup manifest contains an invalid report entry.")
            name = _safe_member_name(record["path"])
            if not name.startswith("reports/") or name in expected_reports:
                raise BackupError("Backup manifest contains an invalid or duplicate report.")
            expected_reports.add(name)
            report_path = stage / name
            if not report_path.is_file():
                raise BackupError(f"Backup report is missing: {name}")
            if report_path.stat().st_size != record.get("size_bytes"):
                raise BackupError(f"Backup report size does not match the manifest: {name}")
            if _sha256(report_path) != record.get("sha256"):
                raise BackupError(f"Backup report SHA-256 does not match the manifest: {name}")
        actual_reports = {
            path.relative_to(stage).as_posix()
            for path in (stage / "reports").glob("*")
        } if (stage / "reports").exists() else set()
        if actual_reports != expected_reports:
            raise BackupError("Backup archive report files do not match the manifest.")
        return stage, {
            "integrity_check": "ok",
            "job_count": verified_db["job_count"],
            "report_count": len(expected_reports),
            "created_at": manifest.get("created_at"),
        }
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def verify_backup(archive_path: Path) -> dict[str, Any]:
    archive_path = archive_path.expanduser().absolute()
    # Verification must also work when the backup volume is mounted read-only.
    with tempfile.TemporaryDirectory(prefix="vdoai-backup-verify-") as temporary:
        stage, metadata = _unpack_and_validate(archive_path, Path(temporary))
        shutil.rmtree(stage, ignore_errors=True)
        return metadata


def restore_backup(archive_path: Path, data_dir: Path) -> dict[str, Any]:
    destination = data_dir.expanduser().absolute()
    if destination.exists() or destination.is_symlink():
        raise BackupError("Restore destination already exists; choose a new empty path to avoid overwriting data.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    stage, metadata = _unpack_and_validate(archive_path, destination.parent)
    try:
        (stage / MANIFEST_NAME).unlink()
        os.chmod(stage, 0o700)
        if (stage / "reports").exists():
            os.chmod(stage / "reports", 0o700)
        os.rename(stage, destination)
    except OSError as exc:
        shutil.rmtree(stage, ignore_errors=True)
        raise BackupError(f"Could not commit restored worker state: {exc}") from exc
    return {"restored_to": str(destination), **metadata}


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Back up, verify or restore VDO.ai worker queue state.")
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("backup", help="Create a consistent SQLite + callback-report archive.")
    backup.add_argument("--data-dir", type=Path, default=Path(os.environ.get("VDOAI_WORKER_DATA_DIR", "/data")))
    backup.add_argument("--output", type=Path, required=True)
    verify = commands.add_parser("verify", help="Verify archive paths, checksums, reports and SQLite integrity.")
    verify.add_argument("--archive", type=Path, required=True)
    restore = commands.add_parser("restore", help="Restore to a NEW directory; existing data is never overwritten.")
    restore.add_argument("--archive", type=Path, required=True)
    restore.add_argument("--data-dir", type=Path, required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "backup":
            result = create_backup(args.data_dir, args.output)
        elif args.command == "verify":
            result = {"archive": str(args.archive), **verify_backup(args.archive)}
        else:
            result = restore_backup(args.archive, args.data_dir)
        print(json.dumps(result, sort_keys=True))
        return 0
    except (BackupError, OSError, sqlite3.Error, ValueError) as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
