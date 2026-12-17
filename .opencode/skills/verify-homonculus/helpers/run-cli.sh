#!/bin/sh
# run-cli.sh — drive the real homonculus CLI and capture evidence.
# Usage: run-cli.sh <evidence-dir> <label> [cli-args...]
# Runs: node <repo-root>/dist/cli/index.js <cli-args...>
# Inherits the caller's environment (set HOMONCULUS_HOME for isolation!).
# Writes <evidence-dir>/<label>.transcript.txt (stdout+stderr) and <label>.exit.
# Prints the transcript; exits with the CLI's exit code.
set -eu

if [ "$#" -lt 2 ]; then
  echo "usage: run-cli.sh <evidence-dir> <label> [cli-args...]" >&2
  exit 2
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO=$(CDPATH= cd -- "$SCRIPT_DIR/../../../.." && pwd)
EV=$1
LABEL=$2
shift 2

if [ ! -f "$REPO/dist/cli/index.js" ]; then
  echo "dist/cli/index.js missing — run 'npm run build' in $REPO first" >&2
  exit 2
fi

mkdir -p "$EV"
set +e
node "$REPO/dist/cli/index.js" "$@" >"$EV/$LABEL.transcript.txt" 2>&1
code=$?
set -e
printf '%s\n' "$code" >"$EV/$LABEL.exit"
cat "$EV/$LABEL.transcript.txt"
exit "$code"