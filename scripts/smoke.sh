#!/usr/bin/env bash
# Tests the finished image like somebody who installs it: starts it with an empty database, uses
# it, replaces its container and checks that everything is still there.
#   scripts/smoke.sh            builds the image first
#   scripts/smoke.sh <image>    tests an existing image
# An existing image needs a built-in health check. Docker always keeps the one of the Dockerfile, but
# images that Podman built through compose lack it; there, only compose.yaml checks the health.
# Works with Docker and Podman; ENGINE=podman chooses one of them. Needs curl on the host.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_IMAGE=docker.io/library/postgres:17-trixie
# Only things with this name are created, and removed again.
NAME="mitenand-smoke-$$"
# Nothing is sent: nobody listens at the address of the mail server.
PUBLIC_URL=http://localhost:3000
# The characters behind the number would break a careless script. In the address they are escaped.
number="$RANDOM$RANDOM$RANDOM"
PASSWORD="$number'\"\\\$x :%"
PASSWORD_IN_URL="$number%27%22%5C%24x%20%3A%25"

engine="${ENGINE:-}"
if [ -z "$engine" ]; then
  if command -v docker >/dev/null; then engine=docker; else engine=podman; fi
fi

work="$(mktemp -d)"
cleanup() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    echo "FAILED. Last lines of the app and the database:" >&2
    for container in "$NAME-app" "$NAME-db"; do "$engine" logs --tail 30 "$container" >&2 || true; done
  fi
  {
    "$engine" rm --force --volumes "$NAME-app" "$NAME-db"
    "$engine" volume rm "$NAME-db" "$NAME-uploads"
    "$engine" network rm "$NAME"
  } >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

step() { echo "== $*"; }
fail() {
  echo "$*" >&2
  exit 1
}

# wait_for <seconds> <what> <command...>
wait_for() {
  local tries=$(($1 * 2)) what="$2"
  shift 2
  for _ in $(seq "$tries"); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 0.5
  done
  fail "Timed out: $what"
}

if [ $# -gt 0 ]; then
  image="$1"
else
  step "Building the image"
  options=()
  # The default format of Podman has no health checks.
  if [ "$engine" = podman ]; then options=(--format docker); fi
  "$engine" build "${options[@]}" --tag localhost/mitenand:smoke --iidfile "$work/image" "$ROOT"
  image="$(cat "$work/image")"
fi

step "Starting an empty database"
"$engine" network create "$NAME" >/dev/null
# Both containers run with the same restrictions as in compose.yaml.
"$engine" run --detach --name "$NAME-db" --network "$NAME" --volume "$NAME-db:/var/lib/postgresql/data" \
  --volume "$ROOT/database/create-user.sh:/docker-entrypoint-initdb.d/create-user.sh:ro,z" \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add SETGID --cap-add SETUID \
  --security-opt no-new-privileges --memory 512m --memory-swap 512m \
  --env POSTGRES_DB=wgapp --env "POSTGRES_PASSWORD=$PASSWORD" "$DB_IMAGE" >/dev/null
# Over TCP: during its first start, PostgreSQL only listens on its socket.
wait_for 60 "database" "$engine" exec "$NAME-db" psql --host 127.0.0.1 --username wgapp --command 'select 1'

start_app() {
  "$engine" run --detach --name "$NAME-app" --network "$NAME" --publish 127.0.0.1::3000 \
    --read-only --tmpfs /tmp:size=64m,mode=1777 --cap-drop ALL --security-opt no-new-privileges \
    --memory 1g --memory-swap 1g --volume "$NAME-uploads:/data/uploads" --health-interval 2s \
    --env "DATABASE_URL=postgres://wgapp:$PASSWORD_IN_URL@$NAME-db:5432/wgapp" --env "PUBLIC_URL=$PUBLIC_URL" \
    --env SMTP_URL=smtp://127.0.0.1:1 --env MAIL_FROM=wg@example.com "$image" >/dev/null
  base="http://$("$engine" port "$NAME-app" 3000/tcp | head -n 1)"
  wait_for 60 "app" curl --fail --silent "$base/healthz"
}

# call <path> [curl options...], as the signed-in user
call() {
  local path="$1"
  shift
  curl --fail-with-body --silent --show-error --cookie "$work/cookies" --cookie-jar "$work/cookies" \
    --header "Origin: $PUBLIC_URL" "$@" "$base$path"
}
post() { call "$1" --json "$2"; }
sql() { "$engine" exec "$NAME-db" psql --username wgapp --no-align --tuples-only --command "$1"; }
ids() { grep -oE '"id":"[0-9a-f-]{36}"' | cut -d '"' -f 4; }
healthy() { [ "$("$engine" inspect --format '{{.State.Health.Status}}' "$NAME-app")" = healthy ]; }

step "Starting the app"
start_app

step "Checking the start page and the API"
# Into files first: with pipefail, grep -q could break the pipe of curl.
call / >"$work/index.html"
grep -q '<div id="root">' "$work/index.html" || fail "The start page is not the web app"
asset="$(grep -oE '/assets/[^"]+\.js' "$work/index.html" | head -n 1)"
call "$asset" >/dev/null
call /api/v1/openapi.json >"$work/openapi.json"
grep -q '"openapi":"3' "$work/openapi.json" || fail "No OpenAPI document"

step "Checking the user and the health check"
uid="$("$engine" exec "$NAME-app" sh -c 'while read -r key real _; do [ "$key" != Uid: ] || echo "$real"; done </proc/1/status')"
[ -n "$uid" ] && [ "$uid" != 0 ] || fail "The app runs as user '$uid'"
wait_for 30 "health check" healthy

step "Checking that the app is no superuser of the database"
for attempt in "copy (select 1) to program 'true'" "alter role wgapp superuser" \
  "grant pg_execute_server_program to wgapp"; do
  if sql "$attempt" >/dev/null 2>"$work/refused"; then fail "Allowed: $attempt"; fi
  grep -q 'permission denied' "$work/refused" || fail "Unexpected answer to: $attempt"
done

step "Creating an account, an expense, a receipt and a task"
login='"password":"a-long-password"'
post /api/v1/auth/register "{\"email\":\"anna@example.com\",\"name\":\"Anna\",$login}"
token="$(sql 'select text from email_outbox' | sed -n 's/.*[?&#]token=\([A-Za-z0-9_-]*\).*/\1/p')"
[ -n "$token" ] || fail "No link in the mail"
post /api/v1/auth/verify "{\"token\":\"$token\",$login}" >/dev/null
post /api/v1/households '{"name":"Smoke"}' >"$work/household"
{ read -r household && read -r member; } < <(ids <"$work/household")
entry=11111111-1111-4111-8111-111111111111
receipt=22222222-2222-4222-8222-222222222222
in_household="/api/v1/households/$household"
post "$in_household/expenses" "{\"id\":\"$entry\",\"description\":\"Einkauf\",\"amount\":1250,\"payerId\":\"$member\",
  \"split\":{\"mode\":\"equal\",\"memberIds\":[\"$member\"]}}" >/dev/null
call "$in_household/entries/$entry/receipts?id=$receipt" \
  --form "file=@\"$ROOT/apps/web/public/icon-512.png\";type=image/png" >/dev/null
call "$in_household/receipts/$receipt" >"$work/before.webp"
[ -s "$work/before.webp" ] || fail "The receipt is empty"
task=44444444-4444-4444-8444-444444444444
post "$in_household/tasks" "{\"id\":\"$task\",\"title\":\"Velo\",\"assigneeId\":\"$member\",\"dueOn\":\"2027-01-31\"}" >/dev/null

step "Checking the live updates"
# As the real user of the database. Stays open, because the app has to stop in spite of it.
call "$in_household/events" --no-buffer >"$work/events" 2>/dev/null &
stream=$!
wait_for 10 "stream of events" test -s "$work/events"
item=33333333-3333-4333-8333-333333333333
post "$in_household/shopping" "{\"id\":\"$item\",\"name\":\"Milch\"}" >/dev/null
wait_for 5 "message about the shopping list" grep -q '^data: shopping$' "$work/events"

step "Replacing the app container"
"$engine" stop "$NAME-app" >/dev/null
code="$("$engine" inspect --format '{{.State.ExitCode}}' "$NAME-app")"
[ "$code" = 0 ] || fail "The app did not stop cleanly: exit code $code"
wait "$stream" || true
"$engine" rm "$NAME-app" >/dev/null
start_app
call "$in_household/entries" >"$work/entries"
grep -q "$entry" "$work/entries" || fail "The expense is gone"
call "$in_household/receipts/$receipt" >"$work/after.webp"
cmp "$work/before.webp" "$work/after.webp" || fail "The receipt has changed"
call "$in_household/shopping" >"$work/shopping"
grep -q "$item" "$work/shopping" || fail "The shopping item is gone"
call "$in_household/tasks" >"$work/tasks"
grep -q "$task" "$work/tasks" || fail "The task is gone"

step "PASSED"
