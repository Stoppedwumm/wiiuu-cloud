#!/bin/sh
set -eu
mkdir -p "$STATE_DIR"
# Replace flock with Node, retaining the lock and delivering Docker signals.
exec flock --exclusive --nonblock --no-fork "$STATE_DIR/controller.lock" "$@"
