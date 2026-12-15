#!/usr/bin/env bash
# A checkout verified on Linux, from this Mac, in the OrbStack machine «cadrega-linux»
# (docs/cross-platform.md): its files copied into a temporary folder of the machine (the Mac's
# node_modules holds macOS binaries and stays untouched), installed from the machine's pnpm store,
# then typecheck:core, build:core, the portable vitest suite, the full build, the headless core
# smoke (scripts/ops/core-smoke.mjs) and, where the machine has a display server and Chromium's
# libraries, the Electron boot smoke. The folder is removed on exit; nothing of the person's
# is read or written, on the Mac or in the machine.
#
#   scripts/ops/linux-smoke.sh [checkout] [--machine NAME] [--tracked-only] [--vitest "paths…"]
#                              [--skip-test REGEX] [--electron auto|on|off] [--keep]
#
#   checkout        the checkout or worktree to verify (default: the one this script is in)
#   --machine       the OrbStack machine (default: cadrega-linux)
#   --tracked-only  copy only the files Git tracks (default: also untracked, not ignored, files)
#   --vitest        the vitest paths (default: the portable suite, as cross-platform.yml runs it)
#   --skip-test     leave out the tests whose full name matches REGEX (a known failure)
#   --electron      auto: when xvfb-run and libnss3 are there; on: required; off: never
#   --keep          keep the machine's copy, and print where it is
set -euo pipefail

MACHINE=cadrega-linux
CHECKOUT=""
TRACKED_ONLY=0
VITEST="packages/core/src/cli.test.ts packages/connect/src/computer-locks.test.ts packages/connect/src/channel.test.ts packages/terminal/src/output.test.ts packages/workspace packages/semantic"
SKIP_TEST=""
ELECTRON=auto
KEEP=0

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --machine) MACHINE=$2; shift 2 ;;
    --tracked-only) TRACKED_ONLY=1; shift ;;
    --vitest) VITEST=$2; shift 2 ;;
    --skip-test) SKIP_TEST=$2; shift 2 ;;
    --electron) ELECTRON=$2; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) usage ;;
    -*) echo "linux-smoke: unknown option $1" >&2; usage 2 ;;
    *) CHECKOUT=$1; shift ;;
  esac
done
case "$ELECTRON" in auto|on|off) ;; *) echo "linux-smoke: --electron is auto, on or off" >&2; exit 2 ;; esac

if [ -z "$CHECKOUT" ]; then CHECKOUT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel); fi
CHECKOUT=$(cd "$CHECKOUT" && pwd -P)
git -C "$CHECKOUT" rev-parse --git-dir >/dev/null 2>&1 || { echo "linux-smoke: $CHECKOUT is not a Git checkout" >&2; exit 2; }
command -v orb >/dev/null || { echo "linux-smoke: OrbStack's orb command is not on PATH" >&2; exit 2; }
in_vm() { orb -m "$MACHINE" "$@"; }
in_vm true 2>/dev/null || { echo "linux-smoke: the machine $MACHINE is not running (orb start $MACHINE)" >&2; exit 2; }

# OrbStack shares the Mac's files at the same path, and at /mnt/mac/<path>.
if in_vm test -d "$CHECKOUT"; then SOURCE=$CHECKOUT
elif in_vm test -d "/mnt/mac$CHECKOUT"; then SOURCE=/mnt/mac$CHECKOUT
else echo "linux-smoke: $MACHINE does not see $CHECKOUT (neither at its path nor under /mnt/mac)" >&2; exit 2; fi

REVISION=$(git -C "$CHECKOUT" rev-parse --short HEAD)
DIRTY=$(git -C "$CHECKOUT" status --porcelain | wc -l | tr -d ' ')
# After a sync: btrfs (OrbStack's) counts a removed folder's space as used until it commits.
used_mb() { in_vm sync; in_vm df -B1M --output=used / | tail -1 | tr -d ' '; }
# The store pnpm uses in the machine's home (orb starts in the Mac's folder, where pnpm names another).
store_mb() { in_vm bash -c 'cd && d=$(pnpm store path 2>/dev/null) && [ -d "$d" ] && du -sm "$d" | cut -f1 || echo 0'; }
USED_BEFORE=$(used_mb)
STORE_BEFORE=$(store_mb)
WORK=$(in_vm bash -c 'mkdir -p "$HOME/.cache/cadrega-smoke" && mktemp -d "$HOME/.cache/cadrega-smoke/run.XXXXXX"')

# Processes of the machine whose command line names the copy, but this check itself: the folder
# arrives on stdin and is matched through the environment, so no command line of the check names it.
processes_in_work() {
  printf '%s' "$WORK" | in_vm bash -c 'read -r W; export W; ps -eo pid=,args= | awk "index(\$0, ENVIRON[\"W\"])"'
}

cleanup() {
  local status=$?
  set +e
  local left
  left=$(processes_in_work)
  if [ -n "$left" ]; then
    echo "linux-smoke: processes left in $MACHINE, ended now:" >&2
    echo "$left" >&2
    echo "$left" | awk '{print $1}' | in_vm xargs -r kill -9 2>/dev/null
    [ "$status" -eq 0 ] && status=1
  fi
  if [ "$KEEP" -eq 1 ]; then
    echo "linux-smoke: kept $MACHINE:$WORK (orb -m $MACHINE rm -rf '$WORK' to remove it)"
  else
    in_vm rm -rf "$WORK"
    in_vm rmdir "$(dirname "$WORK")" 2>/dev/null
  fi
  # pnpm registers each install in its store (projects/<hash> -> the folder, for `pnpm store
  # prune`): the copy's link, and those of earlier copies already removed, would point nowhere.
  in_vm bash -c 'cd && p=$(pnpm store path 2>/dev/null)/projects && [ -d "$p" ] &&
    find "$p" -maxdepth 1 -type l -lname "*/.cache/cadrega-smoke/*" ! -exec test -e {} \; -delete' 2>/dev/null
  local used_after store_after
  used_after=$(used_mb)
  store_after=$(store_mb)
  echo "== $MACHINE disk: / used ${USED_BEFORE} MB -> ${used_after} MB ($((used_after - USED_BEFORE)) MB); pnpm store ${STORE_BEFORE} MB -> ${store_after} MB"
  if [ "$status" -eq 0 ]; then echo "== linux-smoke PASS"; else echo "== linux-smoke FAIL ($status)"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "== linux-smoke: $CHECKOUT @ $REVISION ($DIRTY uncommitted changes) in $MACHINE:$WORK"
in_vm bash -c 'echo "== $(. /etc/os-release && echo "$PRETTY_NAME") $(uname -m), node $(node -v), pnpm $(pnpm -v), $(nproc) CPUs, $(df -h --output=avail / | tail -1 | tr -d " ") free"'

# The checkout's own files, as Git sees them (never node_modules, target, dist or anything ignored).
if [ "$TRACKED_ONLY" -eq 1 ]; then LIST=(ls-files -z -c); else LIST=(ls-files -z -c -o --exclude-standard); fi
git -C "$CHECKOUT" "${LIST[@]}" | in_vm bash -c 'cd "$1" && tar --null --ignore-failed-read -T - -cf - 2>/dev/null | tar -xf - -C "$2"' _ "$SOURCE" "$WORK"
echo "== copied $(in_vm bash -c 'find "$1" -type f | wc -l' _ "$WORK") files ($(in_vm du -sh "$WORK" | cut -f1))"

# The steps, in the machine. A failed step is reported and the next ones run, unless they need it.
in_vm bash -s -- "$WORK" "$VITEST" "$SKIP_TEST" "$ELECTRON" <<'REMOTE'
set -uo pipefail
WORK=$1 VITEST=$2 SKIP_TEST=$3 ELECTRON=$4
cd "$WORK"
export CI=1 NO_COLOR=1 FORCE_COLOR=0
# pnpm 11 would install again, with every lifecycle script, before each `pnpm <script>`.
export pnpm_config_verify_deps_before_run=false
# A download Electron needs is kept in the copy, and goes with it.
export electron_config_cache="$WORK/.electron-cache"
results=() failed=0
step() {
  local name=$1 start=$SECONDS
  shift
  echo
  echo "::: $name"
  if "$@"; then results+=("PASS  $name ($((SECONDS - start)) s)"); return 0; fi
  results+=("FAIL  $name ($((SECONDS - start)) s)")
  failed=1
  return 1
}
skip() { results+=("SKIP  $1: $2"); echo; echo "::: $1 skipped: $2"; }
finish() {
  echo
  echo "== steps"
  printf '   %s\n' "${results[@]}"
  exit "$failed"
}
install_deps() {
  pnpm install --frozen-lockfile --ignore-scripts --offline 2>&1 | tail -3 ||
    { echo "(the machine's pnpm store lacks some packages: fetching them)"; pnpm install --frozen-lockfile --ignore-scripts --prefer-offline 2>&1 | tail -3; }
}
vitest() {
  # shellcheck disable=SC2086 # the paths are words
  if [ -n "$SKIP_TEST" ]; then pnpm vitest run $VITEST -t "^(?!.*(${SKIP_TEST}))"; else pnpm vitest run $VITEST; fi
}
rebuild() { pnpm rebuild node-pty esbuild 2>&1 | tail -2; }
build() { pnpm build 2>&1 | tail -4; }
electron_ready() { command -v xvfb-run >/dev/null && compgen -G "/usr/lib/*-linux-gnu/libnss3.so" >/dev/null && compgen -G "/usr/lib/*-linux-gnu/libgtk-3.so.0" >/dev/null; }
electron_smoke() { node node_modules/electron/install.js && xvfb-run -a node scripts/ops/electron-smoke.mjs --root "$WORK"; }

step "pnpm install (offline from the machine's store)" install_deps || finish
step "pnpm rebuild node-pty esbuild" rebuild || finish
step "pnpm typecheck:core" pnpm typecheck:core
step "pnpm build:core" pnpm build:core || finish
step "pnpm vitest run (portable suite${SKIP_TEST:+, without /$SKIP_TEST/})" vitest
step "pnpm build" build || finish
step "core smoke: HTTP / + SSE /events + SIGTERM + no orphans" node scripts/ops/core-smoke.mjs --root "$WORK"
case "$ELECTRON" in
  off) skip "electron smoke" "--electron off" ;;
  on) step "electron smoke (xvfb)" electron_smoke ;;
  auto)
    if electron_ready; then step "electron smoke (xvfb)" electron_smoke
    else skip "electron smoke" "no xvfb-run or Chromium libraries here (docs/cross-platform.md: ~261 MB of packages; GitHub's ubuntu-latest runs it)"; fi ;;
esac
finish
REMOTE
