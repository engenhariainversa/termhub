#!/usr/bin/env bash
# Blue/green deploy for termhub.
#
# Builds and starts the inactive color, waits for it to report healthy, then
# switches the proxy nginx vhost to it and stops the previously active
# container right after the switch. Any failure before the nginx switch
# (build, health check, or a bad nginx config) leaves the previously active
# container serving traffic — there is no window where nothing answers
# requests. The old container drains on SIGTERM (spec 2026-09-27 §5.2): it
# sends its agents to the new color with close 1012, then every browser
# WebSocket, then exits — `stop -t 30` gives it up to 30s to do that before
# Docker kills it.
#
# Usage:
#   bash deploy/blue-green.sh              # deploy: build + switch to the inactive color
#   bash deploy/blue-green.sh --rollback   # switch back to the other (stopped) color
#   bash deploy/blue-green.sh --check      # only the commit-order check below; touches nothing
#
# Commit order (TER-1352): each color's commit is recorded in $STATE_DIR/deployed-sha-<color>. A deploy
# whose commit is a strict ancestor of the active color's commit is refused before anything is built
# (a re-run of an old job would otherwise put older code over what is live). Re-deploying the same
# commit is allowed. ALLOW_OLDER_DEPLOY=1 deploys the older commit on purpose; --rollback is never
# checked, since going back is its job.
#
# Env vars (all have production defaults for jarvis; override for local runs):
#   ENV_FILE         .env passed to docker compose (default: .env)
#   STATE_FILE       records the active color; its directory also holds the
#                    rendered vhost + backup (default: /mnt/hd2tb/projetos/termhub/active-color)
#   PROXY_CONF       nginx vhost file to render in place (default: /mnt/hd2tb/proxy/nginx/conf.d/termhub.dev.conf)
#   PROXY_CONTAINER  nginx container name (default: proxy-nginx)
#   DRAIN_DELAY      seconds to wait after the nginx switch before stopping the old color, so requests
#                    already in flight on the old nginx workers finish (default: 3)
#   DRY_RUN          when 1, print the command sequence instead of running it (default: 0)
#   ALLOW_OLDER_DEPLOY  when 1, deploy even when HEAD is older than the active color's commit (default: 0)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

ENV_FILE="${ENV_FILE:-.env}"
STATE_FILE="${STATE_FILE:-/mnt/hd2tb/projetos/termhub/active-color}"
PROXY_CONF="${PROXY_CONF:-/mnt/hd2tb/proxy/nginx/conf.d/termhub.dev.conf}"
PROXY_CONTAINER="${PROXY_CONTAINER:-proxy-nginx}"
DRY_RUN="${DRY_RUN:-0}"
ALLOW_OLDER_DEPLOY="${ALLOW_OLDER_DEPLOY:-0}"
VHOST_TEMPLATE="$REPO_ROOT/deploy/nginx/termhub.dev.conf.tmpl"
STATE_DIR="$(dirname "$STATE_FILE")"

# The commit this build comes from, baked into the web bundle and shown in the chat's header: it is
# what tells a screen apart from a cached one without anybody guessing. Empty outside a checkout,
# where the bundle falls back to its build time.
VITE_BUILD_SHA="$(git rev-parse --short HEAD 2>/dev/null || true)"
export VITE_BUILD_SHA

COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.proxy.yml --profile prod)

log() {
  echo "[blue-green] $*"
}

# run <description> <cmd...>: executes <cmd...>, or under DRY_RUN just prints it.
run() {
  local desc="$1"
  shift
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: $desc"
    printf ' +'
    printf ' %q' "$@"
    printf '\n'
  else
    log "$desc"
    "$@"
  fi
}

# Make sure the directory that holds the state file (and the rendered
# vhost/backup, see switch_proxy) exists before anything tries to write to it.
run "ensure state dir exists" mkdir -p "$STATE_DIR"

# Source of truth, in order: (1) which container the live nginx vhost points
# at — that's what's actually serving traffic; (2) the last color this
# script wrote; (3) docker ps, as a last resort (e.g. before the vhost or
# state file exist at all). Prints blue / green / legacy / none.
#
# Anchored to the directive that names the container (and comment lines
# stripped first) so a color name mentioned in a comment elsewhere in the file
# can never be mistaken for the active one.
#
# Two spellings are accepted. The template renders `set $upstream_app
# <container>;` and proxies through that variable, because a `proxy_pass` with
# the host spelled out creates an implicit nginx server group named
# `host:port`, which shadows the resolver and pins the upstream to the IP it
# had when the config was loaded. A vhost rendered before that change still
# says `proxy_pass http://termhub-app-<color>:3000`, so that form is read too
# — the first deploy after the change reads exactly such a file.
detect_active() {
  local match stripped

  if [ -f "$PROXY_CONF" ]; then
    stripped="$(grep -vE '^[[:space:]]*#' "$PROXY_CONF" 2>/dev/null || true)"
    match="$(grep -oE 'set[[:space:]]+\$upstream_app[[:space:]]+termhub-app-(blue|green)|proxy_pass[[:space:]]+https?://termhub-app-(blue|green)' <<<"$stripped" | grep -oE '(blue|green)$' | head -n1 || true)"
    if [ -n "$match" ]; then
      echo "$match"
      return
    fi
    if grep -qE 'set[[:space:]]+\$upstream_app[[:space:]]+termhub-app;|proxy_pass[[:space:]]+https?://termhub-app:3000' <<<"$stripped"; then
      echo legacy
      return
    fi
  fi

  if [ -f "$STATE_FILE" ]; then
    match="$(cat "$STATE_FILE" 2>/dev/null || true)"
    if [ -n "$match" ]; then
      echo "$match"
      return
    fi
  fi

  local names
  names="$(docker ps --format '{{.Names}}' 2>/dev/null || true)"
  if grep -qx 'termhub-app-blue' <<<"$names"; then
    echo blue
  elif grep -qx 'termhub-app-green' <<<"$names"; then
    echo green
  elif grep -qx 'termhub-app' <<<"$names"; then
    echo legacy
  else
    echo none
  fi
}

# A color container running but NOT the one nginx currently serves is a
# leftover from an earlier interrupted run. Stop it before doing anything
# else — never build/recreate over it blindly, and never treat it as if it
# were the serving container.
cleanup_leftover() {
  local active="$1"
  local names other
  names="$(docker ps --format '{{.Names}}' 2>/dev/null || true)"
  for other in blue green; do
    if [ "$other" != "$active" ] && grep -qx "termhub-app-$other" <<<"$names"; then
      log "leftover: termhub-app-$other is running but nginx currently serves '$active'"
      run "stop leftover app-$other" "${COMPOSE[@]}" stop "app-$other"
    fi
  done
}

# Polls the target's healthcheck for up to 40 x 5s. Fails fast if the
# container isn't even running (crashed on start) instead of waiting out
# the full timeout. On failure, prints the target's last 100 log lines,
# stops only the target (the previously active container is never touched),
# and exits 1.
wait_healthy() {
  local target="$1"
  local container="termhub-app-$target"

  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: poll up to 40x5s (fail fast if not running): docker inspect --format '{{.State.Health.Status}}' $container"
    return 0
  fi

  local i st running
  for i in $(seq 1 40); do
    running="$(docker inspect --format '{{.State.Running}}' "$container" 2>/dev/null || echo false)"
    if [ "$running" != "true" ]; then
      log "attempt $i: $container is not running; failing fast"
      break
    fi
    st="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo starting)"
    log "attempt $i: $container = $st"
    if [ "$st" = "healthy" ]; then
      return 0
    fi
    sleep 5
  done

  log "$container did not become healthy; last 100 log lines:"
  docker logs --tail=100 "$container" || true
  "${COMPOSE[@]}" stop "app-$target"
  log "stopped app-$target; the previously active container keeps serving"
  exit 1
}

# Renders the vhost template for $target, tests it with nginx -t, and
# reloads nginx on success. The rendered file and backup live in
# $STATE_DIR (not conf.d) so no stray .new/.bak ever sits next to the
# vhosts nginx's *.conf include glob loads; PROXY_CONF itself is only ever
# overwritten in place with cp (mv would not be atomic across directories).
# On failure, restores PROXY_CONF from the backup and exits 1 — the
# previous vhost (and thus the previously active container) keeps serving.
switch_proxy() {
  local target="$1"
  local container="termhub-app-$target"
  local rendered="$STATE_DIR/termhub.dev.conf.new"
  local backup="$STATE_DIR/termhub.dev.conf.bak"

  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: sed 's/__APP_HOST__/$container/' $VHOST_TEMPLATE > $rendered"
    log "DRY_RUN: cp $PROXY_CONF $backup"
    log "DRY_RUN: cp $rendered $PROXY_CONF"
    log "DRY_RUN: docker exec $PROXY_CONTAINER nginx -t"
    log "DRY_RUN: docker exec $PROXY_CONTAINER nginx -s reload"
    return 0
  fi

  log "rendering vhost for $container"
  sed "s/__APP_HOST__/$container/" "$VHOST_TEMPLATE" > "$rendered"
  cp "$PROXY_CONF" "$backup"
  cp "$rendered" "$PROXY_CONF"

  if ! docker exec "$PROXY_CONTAINER" nginx -t; then
    log "nginx -t failed for $container; restoring previous vhost"
    cp "$backup" "$PROXY_CONF"
    exit 1
  fi

  log "reloading nginx"
  docker exec "$PROXY_CONTAINER" nginx -s reload
}

# After the switch: a short pause so requests in flight on the old nginx workers finish against the old colour,
# then SIGTERM it. The server drains (spec 2026-09-27 §5.2): it releases its chat runs, sends the agents to the
# new colour with close 1012, then every browser socket, and exits. -t 30 is the upper bound before Docker kills
# it; exit 137 in the log below means the drain did not finish. Colors are only stopped, never removed, so a
# rollback is a plain `docker start`; legacy is renamed to termhub-app-legacy and stopped (not removed).
pause_for_inflight() {
  local delay="${DRAIN_DELAY:-3}"

  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: sleep $delay (in-flight requests on the old nginx workers)"
  else
    sleep "$delay"
  fi
}

retire_old() {
  local old="$1"

  pause_for_inflight

  case "$old" in
    blue | green)
      local t0=$SECONDS
      run "stop app-$old (drains; kept for rollback)" "${COMPOSE[@]}" stop -t 30 "app-$old"
      if [ "$DRY_RUN" != "1" ]; then
        log "app-$old stopped in $((SECONDS - t0))s, exit code $(docker inspect --format '{{.State.ExitCode}}' "termhub-app-$old" 2>/dev/null || echo '?')"
      fi
      ;;
    legacy)
      run "rename legacy termhub-app -> termhub-app-legacy" docker rename termhub-app termhub-app-legacy
      run "stop termhub-app-legacy (kept for manual rollback)" docker stop termhub-app-legacy
      ;;
    none)
      log "no previously active container to retire"
      ;;
  esac

  # A termhub-app-legacy left over from an earlier first-run deploy is no
  # longer needed once a later deploy has succeeded; clean it up quietly.
  if [ "$old" != "legacy" ]; then
    if [ "$DRY_RUN" = "1" ]; then
      log "DRY_RUN: docker rm -f termhub-app-legacy (if present)"
    else
      docker rm -f termhub-app-legacy >/dev/null 2>&1 || true
    fi
  fi
}

# The commit a color runs, as recorded by record_sha (full sha) or by deploy/post-deploy.sh (short sha).
sha_file() {
  echo "$STATE_DIR/deployed-sha-$1"
}

record_sha() {
  local target="$1" sha
  sha="$(git rev-parse --verify -q 'HEAD^{commit}' 2>/dev/null || true)"
  [ -n "$sha" ] || return 0
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: echo $sha > $(sha_file "$target")"
  else
    echo "$sha" > "$(sha_file "$target")" || log "could not record the commit of app-$target (ignored)"
  fi
}

# Resolves a recorded sha (full or short) to a full commit id, fetching from origin once when this
# checkout does not have it (or is shallow, where the ancestry walk would stop short). Prints nothing
# when it cannot be resolved.
resolve_commit() {
  local sha="$1"
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ] || ! git rev-parse --verify -q "$sha^{commit}" >/dev/null 2>&1; then
    if git remote get-url origin >/dev/null 2>&1; then
      log "fetching origin to compare with the active commit ($sha)" >&2
      if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
        git fetch --quiet --unshallow origin 2>/dev/null || true
      else
        git fetch --quiet origin 2>/dev/null || true
      fi
    fi
  fi
  git rev-parse --verify -q "$sha^{commit}" 2>/dev/null || true
}

# Refuses (exit 1, nothing touched) when HEAD is a strict ancestor of the commit the active color runs.
# Anything it cannot decide (no record yet, legacy/none, a commit this checkout cannot find) is let
# through with a log line: the check exists to stop a stale re-run, not to block every unusual deploy.
check_commit_order() {
  local active="$1" head recorded active_commit
  head="$(git rev-parse --verify -q 'HEAD^{commit}' 2>/dev/null || true)"
  if [ -z "$head" ]; then
    log "commit order: not a git checkout; not checked"
    return 0
  fi
  case "$active" in
    blue | green) ;;
    *)
      log "commit order: active is '$active', no recorded commit; not checked"
      return 0
      ;;
  esac
  recorded="$(tr -d '[:space:]' < "$(sha_file "$active")" 2>/dev/null || true)"
  if [ -z "$recorded" ]; then
    log "commit order: no commit recorded for app-$active; not checked"
    return 0
  fi
  active_commit=""
  if [[ "$recorded" =~ ^[0-9a-f]{7,40}$ ]]; then
    active_commit="$(resolve_commit "$recorded")"
  fi
  if [ -z "$active_commit" ]; then
    log "commit order: WARNING: active commit $recorded (app-$active) is not in this checkout; not checked"
    return 0
  fi
  if [ "$active_commit" = "$head" ]; then
    log "commit order: re-deploying the active commit ${head:0:7}; ok"
    return 0
  fi
  if git merge-base --is-ancestor "$head" "$active_commit" 2>/dev/null; then
    if [ "$ALLOW_OLDER_DEPLOY" = "1" ]; then
      log "commit order: ${head:0:7} is older than the active ${active_commit:0:7} (app-$active); deploying anyway (ALLOW_OLDER_DEPLOY=1)"
      return 0
    fi
    log "REFUSED: ${head:0:7} is older than the commit app-$active runs (${active_commit:0:7})."
    log "This looks like a re-run of an old deploy; it would put older code over what is live. Nothing was changed."
    log "To go back on purpose, use 'bash deploy/blue-green.sh --rollback' or set ALLOW_OLDER_DEPLOY=1."
    exit 1
  fi
  log "commit order: ${head:0:7} is not older than the active ${active_commit:0:7}; ok"
}

write_state() {
  local target="$1"
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: echo $target > $STATE_FILE"
  else
    echo "$target" > "$STATE_FILE"
  fi
}

deploy() {
  local active target
  active="$(detect_active)"
  # Before anything else (even the leftover cleanup): a refused deploy changes nothing.
  check_commit_order "$active"
  cleanup_leftover "$active"

  case "$active" in
    blue) target=green ;;
    *) target=blue ;;
  esac
  log "active: $active, target: $target"

  run "build + start app-$target" "${COMPOSE[@]}" up -d --build --no-deps "app-$target"
  record_sha "$target"
  wait_healthy "$target"
  switch_proxy "$target"
  write_state "$target"
  retire_old "$active"

  log "active: $target, retired: $active"
}

rollback() {
  local current target target_container
  current="$(detect_active)"
  cleanup_leftover "$current"

  case "$current" in
    blue) target=green ;;
    green) target=blue ;;
    *)
      log "cannot rollback: current active color is '$current' (expected blue or green; no stopped color to roll back to)"
      exit 1
      ;;
  esac
  target_container="termhub-app-$target"

  if [ "$DRY_RUN" != "1" ]; then
    if ! docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx "$target_container"; then
      log "cannot rollback: $target_container does not exist (no stopped color to roll back to)"
      exit 1
    fi
    if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$target_container"; then
      log "cannot rollback: $target_container is already running"
      exit 1
    fi
  fi

  log "rolling back: current: $current, target: $target"

  run "start $target_container" docker start "$target_container"
  wait_healthy "$target"
  switch_proxy "$target"
  write_state "$target"
  pause_for_inflight
  run "stop app-$current (previously active)" "${COMPOSE[@]}" stop -t 30 "app-$current"

  log "active: $target, stopped: $current"
}

case "${1:-}" in
  --rollback)
    rollback
    ;;
  --check)
    check_commit_order "$(detect_active)"
    ;;
  "")
    deploy
    ;;
  *)
    echo "Usage: $0 [--rollback | --check]" >&2
    exit 1
    ;;
esac
