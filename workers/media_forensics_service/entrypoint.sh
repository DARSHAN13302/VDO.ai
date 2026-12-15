#!/bin/sh
set -eu

DATA_DIR="${VDOAI_WORKER_DATA_DIR:-/data}"

if [ "$(id -u)" -eq 0 ]; then
    # Railway mounts persistent volumes as root. Set ownership and owner-write
    # permissions on the exact directories used by SQLite, work files and reports.
    mkdir -p "$DATA_DIR/work" "$DATA_DIR/reports"
    chown 10001:10001 "$DATA_DIR" "$DATA_DIR/work" "$DATA_DIR/reports"
    chmod 0770 "$DATA_DIR" "$DATA_DIR/work" "$DATA_DIR/reports"
    exec gosu 10001:10001 "$@"
fi

mkdir -p "$DATA_DIR/work" "$DATA_DIR/reports"
exec "$@"
