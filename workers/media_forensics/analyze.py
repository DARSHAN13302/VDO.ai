#!/usr/bin/env python3
"""Deterministic first-pass media inventory for VDO.ai.

This tool does not decode encrypted content, bypass DRM, perform steganography
detection, or declare that a recording is authentic. It records what FFprobe
can actually observe and preserves uncertainty.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

ENCRYPTION_MARKERS = (
    "encv",
    "enca",
    "sinf",
    "schm",
    "tenc",
    "senc",
    "pssh",
    "drm",
    "encryption",
)


class MediaInspectionError(RuntimeError):
    """Raised when the input cannot be safely inventoried."""


class MediaInspectionCancelled(MediaInspectionError):
    """Raised when the caller explicitly cancels a running inspection."""


def _raise_if_cancelled(cancel_check: Callable[[], bool] | None = None) -> None:
    if cancel_check is None:
        return
    try:
        cancelled = cancel_check()
    except Exception as exc:
        raise MediaInspectionError("The cancellation state could not be verified.") from exc
    if cancelled:
        raise MediaInspectionCancelled("Media inspection was cancelled.")


def sha256_file(
    path: Path,
    block_size: int = 8 * 1024 * 1024,
    cancel_check: Callable[[], bool] | None = None,
) -> str:
    """Hash a file without loading it all into memory; stop between blocks on cancellation."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            _raise_if_cancelled(cancel_check)
            block = handle.read(block_size)
            if not block:
                break
            digest.update(block)
    _raise_if_cancelled(cancel_check)
    return digest.hexdigest()


def _stop_process(process: subprocess.Popen[str]) -> None:
    """Terminate FFprobe and always drain its pipes, tolerating an exit race."""
    if process.poll() is not None:
        process.communicate()
        return
    try:
        process.terminate()
    except ProcessLookupError:
        pass
    try:
        process.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            process.kill()
        except ProcessLookupError:
            pass
        process.communicate()


def _run_cancellable_process(
    command: list[str],
    timeout_seconds: int,
    cancel_check: Callable[[], bool] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run a child process while polling cancellation and enforcing a hard timeout."""
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    except OSError as exc:
        raise MediaInspectionError(f"Could not execute media inspection tool: {exc}") from exc

    started = time.monotonic()
    while True:
        try:
            _raise_if_cancelled(cancel_check)
        except BaseException:
            # Any failure to establish cancellation state must stop parsing;
            # do not leave FFprobe running without an owner.
            _stop_process(process)
            raise

        remaining = timeout_seconds - (time.monotonic() - started)
        if remaining <= 0:
            _stop_process(process)
            raise MediaInspectionError(
                f"Media inspection exceeded the {timeout_seconds}-second timeout."
            )

        try:
            stdout, stderr = process.communicate(timeout=min(0.2, remaining))
            return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
        except subprocess.TimeoutExpired:
            continue


def get_ffprobe_version(
    ffprobe_bin: str,
    timeout_seconds: int,
    cancel_check: Callable[[], bool] | None = None,
) -> str:
    result = _run_cancellable_process(
        [ffprobe_bin, "-version"], timeout_seconds, cancel_check,
    )
    if result.returncode != 0:
        detail = result.stderr.strip()[:500]
        raise MediaInspectionError(f"FFprobe version check failed: {detail}")
    return result.stdout.splitlines()[0].strip() if result.stdout else "unknown"


def run_ffprobe(
    path: Path,
    ffprobe_bin: str = "ffprobe",
    timeout_seconds: int = 120,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Collect format, stream, chapter and program metadata as JSON; support active cancellation."""
    version = get_ffprobe_version(ffprobe_bin, timeout_seconds, cancel_check)
    command = [
        ffprobe_bin,
        "-hide_banner",
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-show_chapters",
        "-show_programs",
        "-of",
        "json",
        str(path),
    ]

    result = _run_cancellable_process(command, timeout_seconds, cancel_check)
    if result.returncode != 0:
        detail = result.stderr.strip()[:1500] or "No diagnostic text returned."
        raise MediaInspectionError(f"FFprobe could not inspect the file: {detail}")

    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise MediaInspectionError("FFprobe returned invalid JSON.") from exc

    if not isinstance(data, dict):
        raise MediaInspectionError("FFprobe returned an unexpected document.")

    return {
        "version": version,
        "data": data,
        "stderr": result.stderr.strip(),
    }


def _string_values(value: Any):
    if isinstance(value, dict):
        for key, child in value.items():
            yield str(key)
            yield from _string_values(child)
    elif isinstance(value, list):
        for child in value:
            yield from _string_values(child)
    elif value is not None:
        yield str(value)


def _protection_indicators(probe_data: dict[str, Any]) -> dict[str, Any]:
    searchable_text = " ".join(_string_values(probe_data)).lower()
    found = sorted(marker for marker in ENCRYPTION_MARKERS if marker in searchable_text)

    return {
        "status": "possible_indicators_found" if found else "not_observed_by_ffprobe",
        "indicators": found,
        "interpretation": (
            "Possible protection/encryption markers appeared in FFprobe-visible "
            "metadata. This is an indicator only and requires format-specific review."
            if found
            else
            "No configured marker was visible in FFprobe output. This does not prove "
            "that the file or any track is unencrypted; FFprobe may not expose all boxes."
        ),
    }


def _stream_counts(streams: list[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {
        "video": 0,
        "audio": 0,
        "subtitle": 0,
        "attachment": 0,
        "data": 0,
        "other": 0,
    }
    for stream in streams:
        kind = str(stream.get("codec_type") or "other").lower()
        counts[kind if kind in counts else "other"] += 1
    return counts


def build_report(
    path: Path,
    probe_result: dict[str, Any],
    generated_at: str | None = None,
    hash_before: str | None = None,
    hash_after: str | None = None,
) -> dict[str, Any]:
    probe_data = probe_result.get("data")
    if not isinstance(probe_data, dict):
        raise MediaInspectionError("The probe result has no media metadata.")

    try:
        stat = path.stat()
    except OSError as exc:
        raise MediaInspectionError(f"Could not stat input file: {exc}") from exc

    if not path.is_file():
        raise MediaInspectionError("Input must be a regular file.")

    streams = probe_data.get("streams") or []
    if not isinstance(streams, list):
        streams = []
    streams = [item for item in streams if isinstance(item, dict)]

    subtitles = [
        stream for stream in streams
        if stream.get("codec_type") == "subtitle"
    ]
    attachments = [
        stream for stream in streams
        if stream.get("codec_type") == "attachment"
    ]

    return {
        "schema_version": "1.0",
        "product": "VDO.ai",
        "generated_at": generated_at or datetime.now(timezone.utc).isoformat(),
        "input": {
            "filename": path.name,
            "size_bytes": stat.st_size,
            "sha256": hash_after or sha256_file(path),
            "hash_algorithm": "SHA-256",
        },
        "integrity_check": {
            "stable_during_inspection": (
                hash_before == hash_after if hash_before and hash_after else None
            ),
            "note": (
                "The input hash before and after FFprobe matched."
                if hash_before and hash_after and hash_before == hash_after
                else
                "The input hash changed during inspection; treat the report as non-stable."
                if hash_before and hash_after
                else
                "Only one hash was available; file stability was not verified."
            ),
        },
        "tool": {
            "name": "FFprobe",
            "version": probe_result.get("version", "unknown"),
            "stderr": probe_result.get("stderr", ""),
        },
        "summary": {
            "container_format_names": (probe_data.get("format") or {}).get("format_name"),
            "duration_seconds": (probe_data.get("format") or {}).get("duration"),
            "size_reported_by_probe": (probe_data.get("format") or {}).get("size"),
            "bit_rate": (probe_data.get("format") or {}).get("bit_rate"),
            "stream_counts": _stream_counts(streams),
            "chapter_count": len(probe_data.get("chapters") or []),
            "program_count": len(probe_data.get("programs") or []),
        },
        "streams": streams,
        "chapters": probe_data.get("chapters") or [],
        "programs": probe_data.get("programs") or [],
        "subtitles": subtitles,
        "attachments": attachments,
        "protection_indicators": _protection_indicators(probe_data),
        "warnings": (
            ["The source bytes changed while FFprobe was running."]
            if hash_before and hash_after and hash_before != hash_after
            else []
        ),
        "limitations": [
            "This report reflects FFprobe-visible metadata only.",
            "It does not decode protected media or bypass DRM.",
            "No steganography, malware, deepfake or authenticity verdict is produced.",
            "A missing encryption marker does not prove that all tracks are clear.",
            "Stream and attachment inventory does not mean embedded files were extracted.",
        ],
    }


def inspect_media(
    path: Path,
    ffprobe_bin: str = "ffprobe",
    timeout_seconds: int = 120,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    _raise_if_cancelled(cancel_check)
    if not path.exists():
        raise MediaInspectionError("Input file does not exist.")
    if not path.is_file():
        raise MediaInspectionError("Input must be a regular file.")
    if path.stat().st_size <= 0:
        raise MediaInspectionError("Input file is empty.")

    hash_before = sha256_file(path, cancel_check=cancel_check)
    probe_result = run_ffprobe(
        path=path,
        ffprobe_bin=ffprobe_bin,
        timeout_seconds=timeout_seconds,
        cancel_check=cancel_check,
    )
    hash_after = sha256_file(path, cancel_check=cancel_check)
    return build_report(
        path,
        probe_result,
        hash_before=hash_before,
        hash_after=hash_after,
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create a SHA-256 and FFprobe media inventory report for VDO.ai."
    )
    parser.add_argument("input", type=Path, help="Path to a local media file.")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        help="Write JSON report to this path instead of standard output.",
    )
    parser.add_argument(
        "--ffprobe",
        default=os.environ.get("FFPROBE_BIN", "ffprobe"),
        help="FFprobe executable (default: ffprobe or FFPROBE_BIN).",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=int(os.environ.get("VDOAI_FFPROBE_TIMEOUT", "120")),
        help="Timeout in seconds for each FFprobe invocation.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.timeout < 1 or args.timeout > 3600:
        print("Error: --timeout must be between 1 and 3600 seconds.", file=sys.stderr)
        return 2

    try:
        input_path = args.input.expanduser().resolve()
        output_path = args.output.expanduser().resolve() if args.output else None
        if output_path is not None and output_path == input_path:
            print("Error: report output must not overwrite the original media file.", file=sys.stderr)
            return 2
        report = inspect_media(
            path=input_path,
            ffprobe_bin=args.ffprobe,
            timeout_seconds=args.timeout,
        )
        serialized = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
        if args.output:
            args.output.expanduser().write_text(serialized, encoding="utf-8")
        else:
            sys.stdout.write(serialized)
        return 0
    except (MediaInspectionError, OSError, ValueError) as exc:
        print(f"VDO.ai media inspection failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
