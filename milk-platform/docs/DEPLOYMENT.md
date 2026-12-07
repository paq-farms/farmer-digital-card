# Deployment

The platform is a single Node.js process with an SQLite database file. A small cloud VM (2 vCPU, 2–4 GB
RAM, encrypted disk) is enough for the project's scale.

## Option A — Railway (hosted, quickest)

The repository includes `railway.json` (Node 24, `npm start`, health check `/api/health`).

1. Create a Railway project and a service from this folder (`railway init`, then `railway up` from
   `milk-platform/`), or connect the GitHub repo and set the service **Root Directory** to `milk-platform`.
2. Add a **volume** to the service mounted at `/data` — the database, uploads and backups live there and
   survive redeploys.
3. Set the service variables:
   `APP_ENV=production`, `DATA_DIR=/data`, `HOST=0.0.0.0`, `COOKIE_SECURE=true`, `TRUST_PROXY=true`,
   `APP_TIMEZONE=Asia/Kolkata`. (Railway supplies `PORT`.)
4. Generate a public domain (Settings → Networking) — Railway provides HTTPS.
5. Create the first Super Admin on the running service, typing your own password:

```bash
railway ssh -- npm run create-admin
```

Backups made in the app are written to `/data/backups` on the same volume; download or copy them off
Railway regularly (Settings & Users → Backups), and consider Railway's volume backups as well.

## Option B — your own server

## 1. Server

- Ubuntu 24.04 LTS (or similar) with an **encrypted** data volume.
- Node.js 24 LTS (`node --version`).
- A dedicated system user, e.g. `milk`.
- Firewall: allow 22 (restricted) and 443 only. The app listens on `127.0.0.1` and is reached through a
  reverse proxy.

```bash
sudo useradd --system --create-home --home-dir /opt/milk-platform milk
```

Copy the `milk-platform` folder to `/opt/milk-platform/app`, then as the `milk` user:

```bash
cd /opt/milk-platform/app && npm ci --omit=dev
```

## 2. Configuration (environment variables)

| Variable | Default | Production value |
|---|---|---|
| `APP_ENV` | `production` | `production` (never `demo` on the live server) |
| `PORT` | `4600` | `4600` |
| `HOST` | `127.0.0.1` | `127.0.0.1` (proxy in front) |
| `DATA_DIR` | `./data/<env>` | `/var/lib/milk-platform` (on the encrypted volume) |
| `DB_FILE` | `<DATA_DIR>/milk-platform.db` | leave default |
| `UPLOAD_DIR` | `<DATA_DIR>/uploads` | leave default |
| `BACKUP_DIR` | `<DATA_DIR>/backups` | a separate disk or mounted bucket if possible |
| `COOKIE_SECURE` | `false` | **`true`** (HTTPS only; also enables HSTS) |
| `TRUST_PROXY` | `false` | **`true`** when behind nginx/Caddy (correct client IPs in the audit log) |
| `SESSION_TTL_HOURS` | `12` | `12` |
| `MAX_UPLOAD_MB` | `15` | `15` |
| `AUTO_BACKUP` | on in production | leave on, or `false` if backups are scheduled externally |
| `APP_TIMEZONE` | `Asia/Kolkata` | `Asia/Kolkata` (sessions, dates and pending-age rules use it) |

## 3. First administrator

```bash
cd /opt/milk-platform/app && APP_ENV=production DATA_DIR=/var/lib/milk-platform npm run create-admin
```

Sign in, then under *Settings & Users*: create the other users and their location/laboratory assignments,
confirm parameter ranges and thresholds, enter laboratories and instruments, and the B469 Bluetooth profile.

## 4. systemd service

`/etc/systemd/system/milk-platform.service`:

```ini
[Unit]
Description=Milk Data Collection & Monitoring Platform
After=network.target

[Service]
User=milk
WorkingDirectory=/opt/milk-platform/app
Environment=APP_ENV=production
Environment=DATA_DIR=/var/lib/milk-platform
Environment=COOKIE_SECURE=true
Environment=TRUST_PROXY=true
ExecStart=/usr/bin/node --no-warnings=ExperimentalWarning server/index.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/milk-platform
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now milk-platform
```

## 5. HTTPS reverse proxy

HTTPS is required: browsers allow Bluetooth, geolocation, camera and offline (service worker) features
only on secure origins.

**Caddy** (automatic certificates), `/etc/caddy/Caddyfile`:

```
milk.example.org {
    encode gzip
    request_body { max_size 20MB }
    reverse_proxy 127.0.0.1:4600
}
```

**nginx** equivalent: `proxy_pass http://127.0.0.1:4600;`, `client_max_body_size 20m;`,
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, `proxy_set_header X-Forwarded-Proto $scheme;`,
with a Let's Encrypt certificate.

## 6. Backups

- In the app: *Settings & Users → Backups → Back up now* (Super Admin), or from the shell:

```bash
cd /opt/milk-platform/app && APP_ENV=production DATA_DIR=/var/lib/milk-platform npm run backup
```

  Backups are consistent online copies (safe while the server runs) written to `BACKUP_DIR`. In
  production the server also makes one automatically every 24 hours while it is running (set
  `AUTO_BACKUP=false` to turn this off if backups are scheduled externally).
- Schedule a daily backup with a systemd timer or cron, and copy `BACKUP_DIR` **and** `UPLOAD_DIR`
  (lab report files, photos) off the server, encrypted, keeping at least 30 days.
- Test a restore regularly: stop the service, replace `milk-platform.db` with a backup copy (remove any
  `-wal`/`-shm` files), start the service.

## 7. Updates

1. Back up.
2. Replace the application files (keep `DATA_DIR` untouched).
3. Install dependencies:

```bash
npm ci --omit=dev
```

4. Restart the service:

```bash
sudo systemctl restart milk-platform
```

Schema migrations run automatically at start-up and are recorded in `schema_migrations`.

## 8. Demo / training instance

Run a separate instance (different host or port and its own `DATA_DIR`) with `APP_ENV=demo` and
`npm run demo`. It shows a demo banner, suffixes exports `_DEMO`, allows simulated B469 scans and can be
reset with `npm run seed:demo`. Demo and production never share a database.

## 9. Operations checklist

- `GET /api/health` returns `{ ok: true, environment: "production" }` — use it for uptime monitoring.
- Logs: `journalctl -u milk-platform`.
- Review *Data Quality* and the audit log regularly; export the audit log for project records.
- Run `npm audit` when updating; current advisories come from transitive dependencies of the export
  libraries and do not affect request handling.
