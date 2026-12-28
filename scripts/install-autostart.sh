#!/usr/bin/env bash
# Start the chat at boot through this user's crontab (no sudo).
#   install-autostart.sh [--env-file /absolute/private/server.env]
#   install-autostart.sh --remove
set -eu
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
marker='# chat-autostart'
line=
if [[ ${1-} != --remove ]]; then
    line="@reboot '$root/scripts/start-production.sh'"
    if (( $# )); then
        [[ $# == 2 && $1 == --env-file && $2 == /* && -r $2 ]] || { echo 'Usage: install-autostart.sh [--env-file /absolute/file] | --remove' >&2; exit 1; }
        line+=" --env-file '$2'"
    fi
    line+=" >/dev/null 2>&1 $marker"
fi
# Keep every other entry; never replace a crontab that could not be read.
if ! current="$(LC_ALL=C crontab -l 2>&1)"; then
    [[ $current == 'no crontab for '* ]] || { echo "Cannot read crontab: $current" >&2; exit 1; }
    current=
fi
{
    [[ -z $current ]] || { grep -vF -- "$marker" <<<"$current" || true; }
    [[ -z $line ]] || printf '%s\n' "$line"
} | crontab -
echo 'Crontab now:'
crontab -l
