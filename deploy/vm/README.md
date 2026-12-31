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

## Agents

The administrator agent and the chat account `agent` are off until the server has
a model key. Nothing here has been applied to a server or verified on one.

1. Check Node: `/opt/node/bin/node --version` must be 22.19 or newer (the Pi agent
   packages require it). An older one leaves the agents off; chat still runs.
2. Install the locked packages in `/opt/chat/chat-server` with `npm ci --omit=dev`,
   as for any release.
3. Model key (from build.nvidia.com): add `NVIDIA_API_KEY=...` to
   `/etc/chat/server.env`, owned by root, mode 600.
4. Log access, read only, for the account `chat`. ACLs avoid adding it to `adm`,
   which would open every system log:

   ```
   sudo setfacl -m u:chat:rx /var/log/nginx /var/log/incoming
   sudo setfacl -d -m u:chat:r /var/log/nginx /var/log/incoming
   sudo setfacl -m u:chat:r /var/log/nginx/*.log /var/log/incoming/*.log
   ```

   After the next log rotation, check with `sudo getfacl` that new files are still
   readable. Without access the agent reports these logs as unavailable.

The chat account `agent` answers only users added in Admin > Beta; the list starts
empty.

### Web search and page reading

These run inside the chat server and reach only hosts approved in Admin > Agent
(none at first). For search, add `TAVILY_API_KEY=...` (free at app.tavily.com) to
`/etc/chat/server.env`, restart, and approve `api.tavily.com`; reading a page needs
no key. The server needs outbound HTTPS. Addresses that resolve to this server, a
private network, the tailnet or the metadata service are refused even on approved
hosts, redirects included.

As a second line of defence you may also set your Tailscale access rules so that
the public server cannot open connections to your own devices (check first which
flows you rely on).
