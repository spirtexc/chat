#!/usr/bin/env bash
# Run the chat in production: the backend alone, serving the built chat-ui/dist
# on the same origin. Restarts it when it exits. No Vite.
#   start-production.sh [--env-file /absolute/private/server.env]
#   start-production.sh --stop
set -u
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
state="${CHAT_STATE_DIR:-$HOME/.local/state/chat}"
log="$state/server.log"
pid_file="$state/supervisor.pid"
lock_file="$state/supervisor.lock"
fail() { echo "$*" >&2; echo "$(date -Is) $*" >>"$log" 2>/dev/null; exit 1; }
umask 077
mkdir -p "$state" || fail "Cannot create $state"

if [[ ${1-} == --stop ]]; then
    if flock -n "$lock_file" true; then echo 'Not running.'; exit 0; fi
    kill -TERM "$(cat "$pid_file")" || fail 'Could not signal the supervisor.'
    flock -w 30 "$lock_file" true || fail 'Still running after 30 seconds.'
    echo 'Stopped.'
    exit 0
fi

node_args=()
if (( $# )); then
    [[ $# == 2 && $1 == --env-file && -f $2 && -r $2 ]] || fail 'Usage: start-production.sh [--env-file FILE] | --stop'
    node_args+=("--env-file=$(cd -- "$(dirname -- "$2")" && pwd)/$(basename -- "$2")")
fi
# cron has a minimal PATH; fall back to the login shell's (nvm and similar).
node="$(command -v node || bash -lc 'command -v node')" || fail 'node not found'
[[ -f $root/chat-ui/dist/index.html ]] || fail 'UI is not built: run npm run build in chat-ui/'

exec 9>"$lock_file"
flock -n 9 || fail 'Already running.'
echo "$$" >"$pid_file"

child=
stopping=
trap 'stopping=1; [[ -n $child ]] && kill -TERM "$child" 2>/dev/null' TERM INT
trap '' HUP
delay=1
while [[ -z $stopping ]]; do
    if [[ -f $log ]] && (( $(stat -c %s "$log") > 10485760 )); then mv -f "$log" "$log.1"; fi
    echo "$(date -Is) starting server" >>"$log"
    started=$SECONDS
    # 9>&- so that only this supervisor holds the single-instance lock.
    (cd "$root/chat-server" && exec "$node" "${node_args[@]}" server.js) >>"$log" 2>&1 9>&- &
    child=$!
    wait "$child"
    status=$?
    [[ -n $stopping ]] && break
    # Back off while it keeps failing quickly, up to one minute.
    if (( SECONDS - started > 60 )); then delay=1; else delay=$(( delay * 2 > 60 ? 60 : delay * 2 )); fi
    echo "$(date -Is) server exited (status $status); restarting in ${delay}s" >>"$log"
    sleep "$delay" 9>&- &
    child=$!
    wait "$child"
done
# Let the server finish its current write before returning.
wait "$child" 2>/dev/null
echo "$(date -Is) stopped" >>"$log"
