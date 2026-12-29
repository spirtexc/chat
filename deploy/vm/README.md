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
| `incoming-log.nft`, `incoming-log.service` | `/etc/chat/`, `/etc/systemd/system/`; logs new connections to 22, 80 and 443 || `incoming-rsyslog.conf`, `incoming-logrotate` | `/etc/rsyslog.d/`, `/etc/logrotate.d/`; one file per port in `/var/log/incoming/`, 30 days |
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
sudoers rule for that one command. The newest 30 archives are kept. Run
`pull-backup.sh user@host` by hand before a deployment.

An archive holds `data/` (both databases, uploads, archive) and `admin-auth.json`.
To restore, stop the service, unpack `data/` into an empty data directory owned
by `chat`, put `admin-auth.json` in `/etc/chat/` and start it again. Restoring has
not been rehearsed.
