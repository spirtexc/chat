#!/usr/bin/env bash
# Runs on the backup machine, daily. The key it uses can only run the export on
# the chat server.
#
# The server sends its newest admin backup and retention count: keep the same
# files here, as many as the server keeps. Before the first admin backup it sends
# the live data instead: keep the newest 30 of those.
set -euo pipefail
umask 077
source="${1:?usage: pull-backup.sh user@chat-server}"
dir="${CHAT_BACKUP_DIR:-$HOME/chat-backups}"
mkdir -p "$dir"
work=$(mktemp -d "$dir/.partial-XXXXXX")
trap 'rm -rf "$work"' EXIT
ssh -i "$HOME/.ssh/chat_backup" -o BatchMode=yes -o ConnectTimeout=20 "$source" </dev/null >"$work/export.tar.gz"
tar tzf "$work/export.tar.gz" >"$work/names"
if grep -qx retention "$work/names"; then
    tar xzf "$work/export.tar.gz" -C "$work"
    mkdir -p "$dir/snapshots"
    for file in "$work"/snapshot/*.zip.bak; do
        [ -e "$dir/snapshots/${file##*/}" ] || mv "$file" "$dir/snapshots/"
    done
    if [ -f "$work/admin-auth.json" ]; then mv "$work/admin-auth.json" "$dir/admin-auth.json"; fi
    keep=$(cat "$work/retention")
    if [ "$keep" -gt 0 ]; then
        ls -1t "$dir"/snapshots/*.zip.bak | tail -n +$((keep + 1)) | xargs -r -d '\n' rm -f --
    fi
else
    grep -qx data/identity.sqlite "$work/names"
    grep -qx data/chat.sqlite "$work/names"
    mv "$work/export.tar.gz" "$dir/chat-$(date +%Y%m%d-%H%M%S).tar.gz"
    ls -1t "$dir"/chat-*.tar.gz | tail -n +31 | xargs -r rm -f --
fi
echo "$(date -Is) backup ok" >>"$dir/backup.log"
