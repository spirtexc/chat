#!/usr/bin/env bash
# Linux launcher: stop only the process groups created by this invocation.
set -eu
if (( BASH_VERSINFO[0] < 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] < 3) )); then
    echo 'Bash 4.3+ is required.' >&2
    exit 1
fi
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
for command in node npm setsid; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "Missing $command. See docs/RUN.md." >&2
        exit 1
    fi
done
node "$root/scripts/run-preflight.cjs"
export HOST=127.0.0.1 PORT=3000
pids=()
cleanup() {
    trap - EXIT INT TERM
    for pid in "${pids[@]}"; do kill -TERM -- "-$pid" 2>/dev/null || true; done
    for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo 'Starting chat. Open http://127.0.0.1:5173/ after both services are ready.'
echo 'Ctrl+C stops only this launch. Existing services are never restarted.'
(cd "$root/chat-server" && exec setsid npm start) &
pids+=("$!")
(cd "$root/chat-ui" && exec setsid npm run dev -- --host 127.0.0.1 --port 5173 --strictPort) &
pids+=("$!")
# If either service exits, stop the other instead of leaving an orphan server.
status=0
wait -n "${pids[@]}" || status=$?
echo "A service exited (status $status); stopping this launch." >&2
exit "$status"
