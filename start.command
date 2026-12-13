#!/usr/bin/env sh
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required."
  exit 1
fi
if [ "$1" = "doctor" ]; then
  shift
  exec node "$DIR/doctor.mjs" "$@"
fi
exec node "$DIR/server.mjs" "$@"
