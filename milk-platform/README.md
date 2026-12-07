# Milk Data Collection & Monitoring Platform

**Banas Dairy Milk Quality Analysis Project** — Banas Dairy × SAPL (Sah Astitva Private Limited)

A web platform for recording milk samples in the field (mobile, works offline), analyser and laboratory
readings, B469 optical-analyser scans, experimental studies, data quality control, dashboards, reports
and ML-ready dataset export. English and Gujarati.

| | |
|---|---|
| Server | Node.js ≥ 22.13 (uses the built-in `node:sqlite`), Express 5 |
| Database | SQLite (WAL mode), one file per environment — schema in [`server/schema.sql`](server/schema.sql) |
| Front end | Plain ES modules, no build step, installable PWA with an offline outbox |
| Exports | PDF (pdfkit), Excel (exceljs), CSV, JSON |

## Quick start

```bash
npm install
```

**Demo** (seeds 14 days of clearly-marked demonstration data on first run, then serves on port 4600):

```bash
npm run demo
```

Open http://localhost:4600. A red "DEMO ENVIRONMENT" banner is shown and every export file is suffixed `_DEMO`.

**Production** (empty database; create the first Super Admin, then start):

```bash
npm run create-admin
```

```bash
npm start
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) before putting it on a server.

### Demo accounts

All demo users share the password `DemoPass2026` (demo database only — never used in production).

| Username | Role |
|---|---|
| `admin` | Super Admin (SAPL) |
| `banas` | Banas Dairy Administrator |
| `vet` | AHC / Veterinary Team |
| `collector1`, `collector2` | Milk Collector |
| `dcsop` | DCS Operator |
| `labop` | Laboratory Operator |
| `analyst` | SAPL Data Analyst |
| `manager` | Project Manager |

Reset the demo data at any time with `npm run seed:demo` (stop the server first). The seed script refuses
to run unless `APP_ENV=demo`.

## Tests

```bash
npm test
```

Runs the end-to-end API workflow against a throw-away database: Location → Farmer → Animal → Sample →
analyser readings → B469 scan → laboratory dispatch/report → data quality → verification → reports and
dataset export, plus RBAC, CSRF, immutability and offline-sync idempotency.

## Data principles

- **Nothing is overwritten.** Measurements, B469 raw spectra and lab values are immutable. A correction is a
  new row that supersedes the old one (`supersedes_id`) with a mandatory reason; the original stays visible.
- **No fabricated values.** The system never fills, interpolates or "fixes" a reading. Out-of-range values
  can be saved after confirmation and are flagged for review.
- **Separate data streams.** Prompt analyser, reference laboratory, B469, manual and other-instrument values
  are stored with their source and never mixed. B469 raw, preprocessed, calibration, prediction and lab
  values live in separate tables.
- **Demo data never touches production.** Each environment (`production`, `demo`, `test`) uses its own
  database file; simulated B469 scans are refused in production.
- **No automatic accuracy claims.** Method comparison reports bias, limits of agreement, MAE, RMSE and r on
  paired data only; interpretation is left to the analyst.
- **Everything is audited.** Every create, update, status change, verification, export and login is written
  to an append-only audit log.

## Before go-live — items that need your input

1. **Banas Dairy logo.** Place the official file at `public/img/banas-dairy-logo.png`. Until then the header
   shows a "Banas Dairy" text badge. The SAPL logo is already in place.
2. **B469 Bluetooth profile.** Enter the firmware's GATT service and characteristic UUIDs under
   *Settings & Users → B469 Bluetooth*. Until then the app says "not configured" and does not attempt a
   Bluetooth connection; manual entry and file import work. Contract: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#b469-bluetooth-contract).
3. **Gujarati translations** in `public/js/i18n.js` were written for this build and should be reviewed by a
   native speaker before field use.
4. **Thresholds and plausible ranges** (parameters, pending-hours, sample rules) are sensible defaults and
   should be confirmed by the project team under *Settings & Users*.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — modules, roles and permissions, data model, workflows, B469 contract
- [docs/API.md](docs/API.md) — REST endpoints
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — server setup, TLS, backups, operations
