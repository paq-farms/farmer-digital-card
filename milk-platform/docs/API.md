# REST API

Base path `/api`. JSON in, JSON out (exports return files).

**Authentication.** `POST /api/auth/login` returns a session cookie and a `token`. Browser clients use the
cookie; other clients send `Authorization: Bearer <token>`.

**CSRF.** Every `POST`/`PUT`/`PATCH`/`DELETE` with a cookie session must include `X-Requested-With: mdp`.

**Errors.** `{ "error": "message", "details": { "field": "message" } }` with 400/401/403/404/409/422.
`409` with `details.code: "DUPLICATE_SAMPLE"` (a sample already exists for this source, date and session)
or `422` with `details.code: "OUT_OF_RANGE"` means the request can be repeated with
`confirm_duplicate: true` or `confirm_out_of_range: true` respectively; the record is then saved and flagged.

**Lists** accept `page`, `page_size`, `sort`, `q` and entity filters, and return
`{ rows, total, page, page_size }`. The registers (`/locations`, `/dcs`, `/farmers`, `/animals`,
`/laboratories`, `/instruments`), `/samples`, `/measurements`, `/b469/scans`, `/audit` and `/qc/flags`
also accept `format=csv|xlsx|pdf|json` to export the whole filtered set.

**Permission** column: the permission from `server/lib/reference-data.js` required by the route.

## Auth

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | /auth/login | — | `{ username, password }` |
| POST | /auth/logout | session | |
| GET | /auth/me | session | user, role, permissions, scope |
| POST | /auth/change-password | session | `{ current_password, new_password }` |
| POST | /auth/language | session | `{ language: "en" \| "gu" }` |
| GET | /health | — | `{ ok, environment, time }` |

## Master data

| Method | Path | Permission |
|---|---|---|
| GET | /lookups | master.read |
| GET/POST | /locations, /dcs, /farmers, /animals | master.read / locations.write (locations, dcs), farmers.write, animals.write |
| GET/PATCH | /locations/:id, /dcs/:id, /farmers/:id, /animals/:id | as above |
| GET/POST, GET/PATCH | /laboratories, /laboratories/:id | labs.read / labs.manage |
| GET/POST, GET/PATCH | /instruments, /instruments/:id | master.read / instruments.manage |
| GET | /import/:entity/template | import.master |
| POST | /import/:entity | import.master (multipart `file`; without `commit=true` it only validates and previews) |
| GET/POST, PATCH | /parameters, /parameters/:id | master.read / parameters.manage |

## Samples and measurements

| Method | Path | Permission |
|---|---|---|
| GET | /samples | samples.read |
| GET | /samples/by-code/:code | samples.read |
| GET | /samples/:id | samples.read — includes sources, measurements, scans, lab data, flags, history |
| POST | /samples | samples.create |
| PATCH | /samples/:id | samples.update |
| POST | /samples/:id/status | samples.status |
| POST | /samples/:id/verify | samples.verify — `{ status: "verified" \| "rejected" \| "flagged", note }`; verification is blocked by open error flags |
| POST | /samples/:id/flag | qc.flag |
| POST | /samples/:id/photos | samples.photo (multipart) |
| GET | /attachments/:id | samples.read / labs.read / studies.read |
| POST | /samples/:id/measurements | measurements.create — `{ source, instrument_id, readings: [{ parameter_code, value, unit }] }` (reference-lab values go through `/lab/reports`) |
| GET | /measurements | samples.read |
| POST | /measurements/:id/verify | measurements.verify / labs.verify |
| POST | /measurements/:id/correct | measurements.correct — `{ value, reason }`, creates a new row |
| GET | /measurements/import/template | measurements.import |
| POST | /measurements/import | measurements.import (multipart) |

## B469 (`/api/b469`)

| Method | Path | Permission |
|---|---|---|
| GET/POST/PATCH | /devices, /devices/:id | b469.read / b469.devices |
| GET/POST | /channel-configs | b469.read / b469.devices |
| GET | /ble-config | b469.read |
| GET/POST | /devices/:id/calibrations | b469.read / b469.scan |
| POST | /scans | b469.scan — `{ sample_id, device_id, acquisition_mode, values: [...], ... }` |
| POST | /scans/import | b469.scan (multipart) |
| GET | /scans/import/template | b469.scan |
| GET | /scans | b469.read (`include_simulated=true` to include demo scans) |
| GET | /scans/:id | b469.read (raw values need b469.raw) |
| POST | /scans/:id/status | b469.scan / qc.flag |
| POST | /scans/:id/preprocess | b469.process |
| GET | /repeatability | b469.read |
| GET | /predictions | b469.read |
| POST | /scans/:id/predictions | b469.process |

## Laboratory (`/api/lab`)

| Method | Path | Permission |
|---|---|---|
| POST | /dispatches | labs.dispatch |
| GET | /dispatches | labs.read |
| POST | /dispatches/:id/receive | labs.receive |
| POST | /reports | labs.report (multipart: fields + `values` JSON + `files`) |
| GET | /reports, /reports/:id | labs.read |
| POST | /reports/:id/files | labs.report |
| POST | /reports/:id/verify | labs.verify — `{ status: "verified" \| "rejected" \| "flagged", note }` (note required unless verified) |
| GET | /compare/:sampleId | samples.read |

## Studies (`/api/studies`)

| Method | Path | Permission |
|---|---|---|
| GET/POST | / | studies.read / studies.protocol |
| GET/PATCH | /:id | studies.read / studies.protocol (protocol locked once approved) |
| POST | /:id/protocol-files | studies.protocol |
| POST | /:id/samples | studies.record |
| POST | /:id/observations | studies.record |
| GET | /:id/export | studies.read (`format=xlsx\|csv`) |

## Schedules (`/api/schedules`)

| Method | Path | Permission |
|---|---|---|
| GET/POST | / | schedules.read / schedules.manage |
| PATCH | /:id | schedules.manage |
| GET | /calendar?from&to | schedules.read |
| GET | /day?date | schedules.read |

## Dashboard, analytics, reports

| Method | Path | Permission |
|---|---|---|
| GET | /dashboard | dashboard.read |
| GET | /analytics/trend | analytics.read |
| GET | /analytics/compare-groups | analytics.read |
| GET | /analytics/method-comparison | analytics.read |
| GET | /analytics/dataset | export.datasets (`format=json\|xlsx\|csv`, `part=` for CSV) |
| GET | /reports | any of reports.read / qc.read / studies.read — list available reports |
| GET | /reports/:key | report's own permission; `format=view\|pdf\|xlsx\|csv\|json` |

Report keys: `daily`, `weekly`, `monthly`, `location`, `dcs`, `farmer`, `animal`, `session`, `quality`,
`b469`, `lab_comparison`, `data_quality`, `experiment`, `progress`.

## Administration

| Method | Path | Permission |
|---|---|---|
| GET/POST | /users | users.manage_team |
| PATCH | /users/:id | users.manage_team |
| POST | /users/:id/reset-password | users.manage_team |
| PUT | /users/:id/assignments | users.manage_team |
| GET | /settings | settings.manage / notifications.manage |
| PUT | /settings/:key | settings.manage |
| GET | /audit | audit.read |
| POST/GET | /backup, /backups | backup.run |
| GET | /qc/summary, /qc/flags | qc.read |
| POST | /qc/run | qc.read |
| POST | /qc/flags/:id/resolve | qc.resolve — `{ status: "resolved" \| "dismissed", note }` |
| GET | /notifications | session |
| POST | /notifications/:id/read, /notifications/read-all | session |
| POST | /notifications/generate | notifications.manage |
| POST | /sync | session — `{ batch_uuid, device_label, items: [{ client_uuid, type, created_at, payload }] }` |
| GET | /sync/logs | session (own records unless users.manage) |
