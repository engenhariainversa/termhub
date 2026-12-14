#!/usr/bin/env bash
# Tests for the commit-order check of deploy/blue-green.sh (TER-1352): a deploy of a commit older than
# the one the active color runs is refused before anything is built. docker is a fake that records its
# calls and answers "running, healthy"; the script runs from a throwaway git repository, so nothing
# here talks to Docker, nginx or the network.
#
#   bash deploy/blue-green.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass=0 fail=0

ok() { pass=$((pass + 1)); echo "ok   - $1"; }
not_ok() { fail=$((fail + 1)); echo "FAIL - $1"; if [ -n "${2:-}" ]; then echo "$2"; fi; }
check() { local name="$1"; shift; if "$@"; then ok "$name"; else not_ok "$name" "$(cat "$WORK/out" 2>/dev/null)"; fi; }

# ── fake docker ───────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  ps) if [ "${2:-}" = "-a" ]; then printf '%s\n' $FAKE_EXISTING; else printf '%s\n' $FAKE_RUNNING; fi ;;
  inspect)
    case "$*" in
      *State.Running*) echo true ;;
      *State.Health.Status*) echo healthy ;;
      *State.ExitCode*) echo 0 ;;
    esac ;;
  compose | exec | start | stop | rm | rename | logs) exit 0 ;;
  *) echo "unexpected docker call: $*" >&2; exit 99 ;;
esac
EOF
chmod +x "$WORK/bin/docker"

# ── throwaway repository: c1 -> c2 -> c3 on main, and c2 -> side on another branch ──
REPO="$WORK/repo"
mkdir -p "$REPO/deploy/nginx"
cp "$SCRIPT_DIR/blue-green.sh" "$REPO/deploy/"
cp "$SCRIPT_DIR/nginx/termhub.dev.conf.tmpl" "$REPO/deploy/nginx/"
g() { git -C "$REPO" -c user.name=t -c user.email=t@t -c commit.gpgsign=false "$@"; }
g init -q -b main
g add -A && g commit -q -m c1
C1="$(g rev-parse HEAD)"
g commit -q --allow-empty -m c2
C2="$(g rev-parse HEAD)"
g commit -q --allow-empty -m c3
C3="$(g rev-parse HEAD)"
g checkout -q -b side "$C2"
g commit -q --allow-empty -m side
SIDE="$(g rev-parse HEAD)"
g checkout -q main

STATE="$WORK/state"
# run_bg <head> <active color> <recorded sha or ""> [args...]: resets the state, checks out <head>,
# runs the script; the exit code lands in $code, the output in $WORK/out, docker calls in $FAKE_LOG.
run_bg() {
  local head="$1" active="$2" recorded="$3"
  shift 3
  rm -rf "$STATE"
  mkdir -p "$STATE"
  echo "$active" > "$STATE/active-color"
  if [ -n "$recorded" ]; then echo "$recorded" > "$STATE/deployed-sha-$active"; fi
  sed "s/__APP_HOST__/termhub-app-$active/" "$REPO/deploy/nginx/termhub.dev.conf.tmpl" > "$STATE/vhost.conf"
  cp "$STATE/vhost.conf" "$STATE/vhost.orig"
  g checkout -q --detach "$head"
  : > "$WORK/docker.log"
  code=0
  PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" \
    FAKE_RUNNING="termhub-app-$active" FAKE_EXISTING="${FAKE_EXISTING:-termhub-app-blue termhub-app-green}" \
    STATE_FILE="$STATE/active-color" PROXY_CONF="$STATE/vhost.conf" ENV_FILE=/dev/null DRAIN_DELAY=0 \
    bash "$REPO/deploy/blue-green.sh" "$@" > "$WORK/out" 2>&1 || code=$?
}
exit_is() { [ "$code" = "$1" ]; }
said() { grep -q -- "$1" "$WORK/out"; }
built() { grep -q "compose.* up -d --build" "$WORK/docker.log"; }
no_docker_change() { ! grep -qE "docker (compose|exec|start|stop|rm|rename)" "$WORK/docker.log"; }
vhost_unchanged() { cmp -s "$STATE/vhost.conf" "$STATE/vhost.orig"; }
active_now() { [ "$(cat "$STATE/active-color")" = "$1" ]; }
recorded_for() { [ "$(cat "$STATE/deployed-sha-$1" 2>/dev/null)" = "$2" ]; }

# 1. A newer commit deploys and records its sha for the new color.
run_bg "$C3" green "$C2"
check "newer commit: exits 0" exit_is 0
check "newer commit: builds" built
check "newer commit: switches to blue" active_now blue
check "newer commit: records the full sha for blue" recorded_for blue "$C3"

# 2. The same commit again (a re-run of the live deploy) is allowed.
run_bg "$C3" green "$C3"
check "same commit: exits 0" exit_is 0
check "same commit: says it is a re-deploy" said "re-deploying the active commit"
check "same commit: builds" built

# 3. An older commit (the stale re-run) is refused before anything is touched.
run_bg "$C2" green "$C3"
check "older commit: exits 1" exit_is 1
check "older commit: says REFUSED" said "REFUSED"
check "older commit: points at the escape hatch" said "ALLOW_OLDER_DEPLOY=1"
check "older commit: no docker change (no build, no stop, no nginx)" no_docker_change
check "older commit: vhost untouched" vhost_unchanged
check "older commit: active color untouched" active_now green
check "older commit: blue's record not written" bash -c "[ ! -e '$STATE/deployed-sha-blue' ]"

# 4. Much older (more than one commit behind) is refused too.
run_bg "$C1" green "$C3"
check "two commits behind: exits 1" exit_is 1

# 5. A short sha (as deploy/post-deploy.sh records it) is compared the same way.
run_bg "$C2" green "${C3:0:7}"
check "older than a short recorded sha: exits 1" exit_is 1
run_bg "$C3" green "${C2:0:7}"
check "newer than a short recorded sha: exits 0" exit_is 0

# 6. ALLOW_OLDER_DEPLOY=1 deploys the older commit on purpose.
ALLOW_OLDER_DEPLOY=1 run_bg "$C2" green "$C3"
check "escape hatch: exits 0" exit_is 0
check "escape hatch: says so" said "ALLOW_OLDER_DEPLOY=1"
check "escape hatch: builds" built
check "escape hatch: records the older sha for blue" recorded_for blue "$C2"

# 7. Diverged history (not an ancestor) is not "older": allowed.
run_bg "$SIDE" green "$C3"
check "diverged commit: exits 0" exit_is 0

# 8. Undecidable cases are let through with a log line.
run_bg "$C2" green ""
check "no recorded sha: exits 0" exit_is 0
check "no recorded sha: says not checked" said "no commit recorded"
run_bg "$C2" green "0123456789abcdef0123456789abcdef01234567"
check "unknown recorded sha: exits 0" exit_is 0
check "unknown recorded sha: warns" said "WARNING"
run_bg "$C2" green "not a sha; rm -rf /"
check "garbage in the record: exits 0" exit_is 0

# 9. --check runs only the check.
run_bg "$C2" green "$C3" --check
check "--check older: exits 1" exit_is 1
check "--check older: no docker change" no_docker_change
run_bg "$C3" green "$C2" --check
check "--check newer: exits 0" exit_is 0
check "--check newer: no docker change" no_docker_change

# 10. --rollback is never checked: going back to the stopped color is its job.
run_bg "$C2" green "$C3" --rollback
check "--rollback with a newer active commit: exits 0" exit_is 0
check "--rollback: starts the stopped color" grep -q "docker start termhub-app-blue" "$WORK/docker.log"
check "--rollback: switches to blue" active_now blue

# 11. DRY_RUN still refuses (the check only reads).
DRY_RUN=1 run_bg "$C2" green "$C3"
check "DRY_RUN older: exits 1" exit_is 1

# 12. A shallow checkout (actions/checkout's default) at an old commit, while origin already has the
# newer one: the script fetches the history it needs and still refuses.
g checkout -q main
SHALLOW="$WORK/shallow"
git clone -q --depth 1 --branch main "file://$REPO" "$SHALLOW" 2>/dev/null
git -C "$SHALLOW" fetch -q --depth 1 origin "$C2" && git -C "$SHALLOW" checkout -q --detach "$C2"
# origin's main is C3 from here on; the clone only has C2 (and C3 without history)
git -C "$SHALLOW" update-ref -d refs/remotes/origin/main
git -C "$SHALLOW" reflog expire --expire=now --all && git -C "$SHALLOW" gc -q --prune=now 2>/dev/null
rm -rf "$STATE"; mkdir -p "$STATE"; echo green > "$STATE/active-color"; echo "${C3:0:7}" > "$STATE/deployed-sha-green"
: > "$WORK/docker.log"; code=0
PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" FAKE_RUNNING=termhub-app-green FAKE_EXISTING="termhub-app-blue termhub-app-green" \
  STATE_FILE="$STATE/active-color" PROXY_CONF="$STATE/vhost.conf" ENV_FILE=/dev/null DRAIN_DELAY=0 \
  bash "$SHALLOW/deploy/blue-green.sh" --check > "$WORK/out" 2>&1 || code=$?
check "shallow checkout behind origin: exits 1" exit_is 1
check "shallow checkout behind origin: says REFUSED" said "REFUSED"

echo
echo "$pass passed, $fail failed"
[ "$fail" = "0" ]
