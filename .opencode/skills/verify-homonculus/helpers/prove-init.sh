#!/bin/sh
# prove-init.sh — end-to-end proof of the `init` feature (offline, free).
# Usage: prove-init.sh [evidence-parent-dir]
# Sequence: build -> ready signal -> doctor -> scratch target repo ->
#           init (action) -> read back config (state) -> overwrite guard +
#           --force (side effects) -> cleanup scratch state. Evidence survives.
# Exit 0 only if every assertion passes. Prints the evidence dir on success.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SKILL_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
REPO=$(CDPATH= cd -- "$SCRIPT_DIR/../../../.." && pwd)
RUN="$SCRIPT_DIR/run-cli.sh"
EV_PARENT=${1:-$SKILL_DIR/evidence}
TS=$(date -u +%Y%m%dT%H%M%SZ)
EV="$EV_PARENT/$TS"
mkdir -p "$EV"

BASE=""
cleanup() {
  # Remove only scratch state this script created. Evidence is never touched.
  if [ -n "$BASE" ] && [ -d "$BASE" ]; then
    rm -rf "$BASE"
  fi
}
trap cleanup EXIT

pass() { printf 'PASS: %s\n' "$*" >>"$EV/assertions.txt"; }
fail() {
  printf 'FAIL: %s\n' "$*" >>"$EV/assertions.txt"
  echo "FAIL: $* (evidence: $EV)" >&2
  exit 1
}
expect_exit() { # <label> <expected-code>
  actual=$(cat "$EV/$1.exit")
  [ "$actual" = "$2" ] || fail "$1 exit code: expected $2, got $actual"
  pass "$1 exit code = $2"
}
expect_text() { # <label> <needle>
  grep -q "$2" "$EV/$1.transcript.txt" || fail "$1 transcript missing: $2"
  pass "$1 transcript contains: $2"
}

echo "== launch: build + ready signal =="
(cd "$REPO" && npm run build) >"$EV/build.transcript.txt" 2>&1 || fail "npm run build (see $EV/build.transcript.txt)"
pass "npm run build"
"$RUN" "$EV" version --version >/dev/null
expect_exit version 0
expect_text version "0.1.0"

echo "== doctor: read-only status against isolated empty home =="
BASE=$(mktemp -d)
ISO_HOME="$BASE/homonculus-home"
SCRATCH="$BASE/target-repo"
HOMONCULUS_HOME="$ISO_HOME" "$RUN" "$EV" doctor status >/dev/null
expect_exit doctor 0
expect_text doctor "no items yet"

echo "== drive: init in a scratch target repo =="
mkdir -p "$SCRATCH"
git init -q "$SCRATCH"
cat >"$SCRATCH/package.json" <<'EOF'
{ "name": "scratch-target", "scripts": { "test": "vitest run", "typecheck": "tsc --noEmit", "build": "tsc" } }
EOF

HOMONCULUS_HOME="$ISO_HOME" "$RUN" "$EV" init --cwd "$SCRATCH" init >/dev/null
expect_exit init 0
expect_text init "created"
expect_text init "detected commands"

echo "== resulting state: read back the generated config =="
[ -f "$SCRATCH/homonculus.json" ] || fail "homonculus.json not created"
cp "$SCRATCH/homonculus.json" "$EV/homonculus.json"
node -e '
const assert = require("node:assert");
const c = require(process.argv[1]);
assert.equal(c.commands.test, "npm run test");
assert.equal(c.commands.typecheck, "npm run typecheck");
assert.equal(c.commands.build, "npm run build");
assert.equal(c.commands.setup, "npm install");
assert.equal(c.gates.plan, "approval");
assert.equal(c.intake.label, "homonculus");
' "$SCRATCH/homonculus.json" || fail "config contents wrong (see $EV/homonculus.json)"
pass "config contents: detected commands + defaults correct"

echo "== side effects: overwrite guard, --force, no stray files =="
set +e
HOMONCULUS_HOME="$ISO_HOME" "$RUN" "$EV" init-again --cwd "$SCRATCH" init >/dev/null
set -e
expect_exit init-again 1
expect_text init-again "already exists"

HOMONCULUS_HOME="$ISO_HOME" "$RUN" "$EV" init-force --cwd "$SCRATCH" init --force >/dev/null
expect_exit init-force 0

stray=$(ls -A "$SCRATCH" | grep -v -e '^\.git$' -e '^package\.json$' -e '^homonculus\.json$' || true)
[ -z "$stray" ] || fail "init wrote unexpected files into target repo: $stray"
pass "target repo contains only .git, package.json, homonculus.json"

echo "== cleanup: scratch state removed, evidence survives =="
cleanup
BASE=""
[ -d "$EV" ] && [ -s "$EV/assertions.txt" ] || fail "evidence dir missing after cleanup"
if grep -q '^FAIL' "$EV/assertions.txt"; then fail "assertions contain FAIL"; fi
pass "cleanup done; evidence intact"

echo "PROOF PASSED — evidence: $EV"