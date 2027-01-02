# Public server setup

Runs the chat on an internet-facing Ubuntu host behind nginx. Replace `__DOMAIN__`
with the public name. Administration is not published: nginx answers `404` for
`/admin`, `/api/admin` and `/internal`, so use a private network address (for
example Tailscale Serve) that proxies to `127.0.0.1:3000`.

| File | Installed as |
| --- | --- |
| `chat.service` | `/etc/systemd/system/`; runs as the system account `chat`, code in `/opt/chat` (root-owned), data in `/var/lib/chat/data` |
| `server.env.example` | `/etc/chat/server.env` |
| `nginx-http.conf` | `/etc/nginx/conf.d/`; certificate challenge and redirect |
| `nginx-https.conf` | `/etc/nginx/conf.d/`, after the certificate exists |
| `incoming-log.nft`, `incoming-log.service` | `/etc/chat/`, `/etc/systemd/system/`; logs new connections to 22, 80 and 443 |
| `incoming-rsyslog.conf`, `incoming-logrotate` | `/etc/rsyslog.d/`, `/etc/logrotate.d/`; one file per port in `/var/log/incoming/`, 30 days |
| `chat-backups.conf` | `/etc/systemd/system/chat.service.d/`; makes the admin backup folder writable, stored in `/var/lib/chat/backups` |
| `chat-export` | `/usr/local/sbin/`; writes a backup archive to stdout |
| `pull-backup.sh` | on the backup machine, run daily from cron |

Firewall: allow 80 and 443 both on the host and in the cloud provider's rules.
Never publish 3000.

SSH is not published: the provider's rules have no inbound 22, so administer the
server over the private network. If that network is unavailable, add the rule
back in the provider's console.

## Backups

The backup machine pulls; the public server has no access to it. Its SSH key logs
in to a `chatbackup` account whose `authorized_keys` entry forces
`restrict,command="sudo -n -u chat /usr/local/sbin/chat-export"`, with a matching
sudoers rule for that one command. Run `pull-backup.sh user@host` by hand before a
deployment.

**Admin > Storage & maintenance** sets the rule for both copies. Choose the
destination (default `./data/backups/`) and how many to keep; the server then
makes a backup at the chosen interval, and the daily pull copies the newest one
into `snapshots/`, keeping the same number. Until the first admin backup exists,
the pull copies the live data instead and keeps 30. Neither includes SFTP files.

A live-data archive holds `data/` (both databases, uploads, archive) and `admin-auth.json`.
To restore, stop the service, unpack `data/` into an empty data directory owned
by `chat`, put `admin-auth.json` in `/etc/chat/` and start it again. Restoring has
not been rehearsed.

## SFTP

Private network only. SFTPGo 2.7.6 is unpacked in `/opt/sftpgo`, and the
supervisor runs as its own account `chat-sftp` with files on a fixed-size ext4
image (`/var/lib/chat-sftp.img`, 10 GB) mounted `nosuid,nodev,noexec` at
`/srv/chat-sftp`.

| File | Installed as |
| --- | --- |
| `chat-sftp.service` | `/etc/systemd/system/` |
| `chat-sftp-stub.conf` | `/etc/systemd/system/chat.service.d/`; the website sees an empty folder at the SFTP path |
| `sftp.env.example` | `/etc/chat/sftp.env`; `SFTP_ROOT` and `SFTP_SHARED_SECRET` also go into `server.env` |

The image size limits all personal files together; raise it before approving
more space than it holds. A website backup restore gives every SFTP account an
empty space, so copy the personal files first. See [SFTP](../../docs/SFTP.md).
