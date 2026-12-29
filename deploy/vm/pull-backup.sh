#!/usr/bin/env bash
# Runs on the backup machine: fetch one archive from the chat server, keep the
# newest 30. The key it uses can only run the export on that server.
set -euo pipefail
umask 077
source="${1:?usage: pull-backup.sh user@chat-server}"
dir="${CHAT_BACKUP_DIR:-$HOME/chat-backups}"
mkdir -p "$dir"
part="$dir/.partial-$$"
trap 'rm -f "$part"' EXIT
ssh -i "$HOME/.ssh/chat_backup" -o BatchMode=yes -o ConnectTimeout=20 "$source" >"$part"
tar tzf "$part" data/identity.sqlite data/chat.sqlite >/dev/null
mv "$part" "$dir/chat-$(date +%Y%m%d-%H%M%S).tar.gz"
ls -1t "$dir"/chat-*.tar.gz | tail -n +31 | xargs -r rm -f --
echo "$(date -Is) backup ok" >>"$dir/backup.log"
