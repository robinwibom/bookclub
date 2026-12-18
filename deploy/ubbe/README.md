# Running Merly on Ubbe

Ubbe is the Ubuntu server at home that serves merlyreads.com (the `main` branch) and
dev.merlyreads.com (the `dev` branch), and keeps a nightly encrypted copy of production.

How it fits together:

- **update-site.sh** runs every minute. It fetches `main` and `dev` from GitHub and, when either has
  moved, unpacks it into a new folder and switches a link to it. A broken push can be undone by
  pointing the link back at the previous folder (five are kept).
- **Caddy** serves the two folders on 127.0.0.1:8080 (main) and :8081 (dev). Nothing listens on the
  internet.
- **Cloudflare Tunnel** carries visitors from Cloudflare to Caddy, so no ports are opened on the
  router and Cloudflare handles HTTPS.
- **backup.sh** runs at 03:30 every night and stores an encrypted database dump and a copy of the
  photo buckets for 30 days.

GitHub Pages stays switched on as a fallback while Ubbe settles in.

## 1. User and folders

```sh
sudo adduser --system --group --home /srv/merly merly
sudo mkdir -p /srv/merly/bin /etc/merly
git clone https://github.com/robinwibom/bookclub.git /tmp/merly-src
sudo cp /tmp/merly-src/deploy/ubbe/update-site.sh /tmp/merly-src/deploy/ubbe/backup.sh /srv/merly/bin/
sudo chown -R merly:merly /srv/merly
```

## 2. Packages

```sh
sudo apt install -y git caddy age rclone
# pg_dump must be version 17 or newer to dump Supabase's Postgres 17.
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-client-17
```

## 3. Site updates and Caddy

```sh
sudo -u merly /srv/merly/bin/update-site.sh      # first run clones and unpacks both branches
ls -l /srv/merly/sites                           # main -> releases/main-…, dev -> releases/dev-…
sudo cp /tmp/merly-src/deploy/ubbe/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl -sI http://127.0.0.1:8080/ | head -1        # HTTP/1.1 200 OK
sudo cp /tmp/merly-src/deploy/ubbe/systemd/merly-update.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now merly-update.timer
```

## 4. Cloudflare Tunnel

Install `cloudflared` from Cloudflare's apt repository
(https://pkg.cloudflare.com/index.html), then:

```sh
cloudflared tunnel login                 # opens a link; pick merlyreads.com
cloudflared tunnel create merly          # prints the tunnel id and writes <id>.json
sudo mkdir -p /etc/cloudflared
sudo cp ~/.cloudflared/<TUNNEL-ID>.json /etc/cloudflared/
sudo cp /tmp/merly-src/deploy/ubbe/cloudflared.yml /etc/cloudflared/config.yml
sudo nano /etc/cloudflared/config.yml    # put the tunnel id in both places
sudo cloudflared service install
cloudflared tunnel route dns merly dev.merlyreads.com
```

Check https://dev.merlyreads.com first. When it works, move the main site over:

1. In Cloudflare DNS, delete the four GitHub `A` records on `merlyreads.com` and the `www` CNAME.
2. Run `cloudflared tunnel route dns merly merlyreads.com` and the same for `www.merlyreads.com`.
3. Open https://merlyreads.com and sign in.

To fall back to GitHub Pages, put the old records back (185.199.108.153 to .111.153, and
`www` → robinwibom.github.io, all grey cloud).

## 5. Nightly backup

Make a key pair **on your own computer, not on Ubbe**, and keep the private key in your password
manager. Ubbe only ever gets the public half, so a stolen disk can't be read.

```sh
age-keygen -o merly-backup.key      # prints "Public key: age1…"
```

On Ubbe:

```sh
sudo cp /tmp/merly-src/deploy/ubbe/backup.env.example /etc/merly/backup.env
sudo nano /etc/merly/backup.env     # database URL with password, and the age1… public key
sudo chown merly:merly /etc/merly/backup.env && sudo chmod 600 /etc/merly/backup.env
```

The buckets are copied through Supabase's S3 endpoint. In the Supabase dashboard open
Storage → S3 Connection, create an access key, then:

```sh
sudo -u merly rclone config create merly s3 provider=Other \
  endpoint=https://qsaoilwlnczdqjflhlnk.storage.supabase.co/storage/v1/s3 region=eu-west-1 \
  access_key_id=<KEY-ID> secret_access_key=<SECRET>
sudo -u merly /srv/merly/bin/backup.sh                 # try it once
sudo cp /tmp/merly-src/deploy/ubbe/systemd/merly-backup.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now merly-backup.timer
```

The latest bucket copy also sits unencrypted in /srv/merly/backups/storage/current, because
rclone only fetches what changed. Only the `merly` user can read it.

### Restoring

On your own computer, with the private key:

```sh
age -d -i merly-backup.key merly-2026-12-18.dump.age > merly.dump
pg_restore --no-owner --no-privileges -d "<database url of the project to restore into>" merly.dump
```

Try a restore into the staging project now and then, so you know the backups work.

## Updating these scripts

The copies in /srv/merly/bin don't update themselves. After a change to this folder, copy the
scripts again (step 1) and reload systemd if a unit changed.
