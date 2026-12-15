#!/bin/sh
set -eu

DATA_DIR="${VDOAI_WORKER_DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/work" "$DATA_DIR/reports"

if [ "$(id -u)" -eq 0 ]; then
    # Railway mounts persistent volumes as root. Correct only the mount and its
    # immediate application directories, then run the worker as the image UID.
    chown 10001:10001 "$DATA_DIR" "$DATA_DIR/work" "$DATA_DIR/reports"
    exec gosu 10001:10001 "$@"
fi

exec "$@"
