-- =====================================================================
-- MILK DATA COLLECTION & MONITORING PLATFORM — relational schema
-- Banas Dairy Milk Quality Analysis Project / SAPL
--
-- Principles
--  * One master record per milk sample; measurements, B469 scans, lab
--    reports, attachments and experimental observations link to it.
--  * Raw data is immutable: measured values and raw spectral values
--    cannot be UPDATEd or DELETEd (enforced by triggers below).
--    Corrections are new rows that reference the original.
--  * Master data is never hard-deleted; it is deactivated via status.
--  * Every write is recorded in audit_logs by the application layer.
-- =====================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------------
-- 1-2. Users, roles, sessions, assignments
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roles (
  code         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT,
  scope_kind   TEXT NOT NULL CHECK (scope_kind IN ('all','location','laboratory'))
);

CREATE TABLE IF NOT EXISTS users (
  id                   INTEGER PRIMARY KEY,
  user_code            TEXT NOT NULL UNIQUE,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name            TEXT NOT NULL,
  phone                TEXT,
  email                TEXT,
  role_code            TEXT NOT NULL REFERENCES roles(code),
  password_hash        TEXT NOT NULL,
  is_active            INTEGER NOT NULL DEFAULT 1,
  language             TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','gu')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_logins        INTEGER NOT NULL DEFAULT 0,
  locked_until         TEXT,
  last_login_at        TEXT,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role_code);

-- Which villages / DCS centres / laboratories a user may work with.
CREATE TABLE IF NOT EXISTS user_assignments (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  scope_type  TEXT NOT NULL CHECK (scope_type IN ('location','dcs','laboratory')),
  scope_id    INTEGER NOT NULL,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, scope_type, scope_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at    TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  revoked_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ---------------------------------------------------------------------
-- 3-4. DCS centres and locations (L-codes)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dcs_centres (
  id          INTEGER PRIMARY KEY,
  dcs_code    TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  village     TEXT,
  taluka      TEXT,
  district    TEXT,
  state       TEXT DEFAULT 'Gujarat',
  contact     TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS locations (
  id                     INTEGER PRIMARY KEY,
  location_code          TEXT NOT NULL UNIQUE,          -- L1, L2 ...
  village_name           TEXT NOT NULL,
  taluka                 TEXT,
  district               TEXT,
  state                  TEXT DEFAULT 'Gujarat',
  dcs_id                 INTEGER REFERENCES dcs_centres(id),
  collection_route       TEXT,
  gps_lat                REAL CHECK (gps_lat IS NULL OR gps_lat BETWEEN -90 AND 90),
  gps_lng                REAL CHECK (gps_lng IS NULL OR gps_lng BETWEEN -180 AND 180),
  assigned_collector_id  INTEGER REFERENCES users(id),
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by             INTEGER REFERENCES users(id),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_locations_dcs ON locations(dcs_id);

-- ---------------------------------------------------------------------
-- 5-6. Farmers (F-codes) and animals (C-codes)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS farmers (
  id                 INTEGER PRIMARY KEY,
  farmer_code        TEXT NOT NULL UNIQUE,              -- F1, F2 ...
  full_name          TEXT NOT NULL,
  contact_number     TEXT,
  location_id        INTEGER NOT NULL REFERENCES locations(id),
  dcs_id             INTEGER REFERENCES dcs_centres(id),
  dcs_member_number  TEXT,
  declared_animals   INTEGER CHECK (declared_animals IS NULL OR declared_animals >= 0),
  ownership_notes    TEXT,
  registration_date  TEXT NOT NULL DEFAULT (date('now')),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by         INTEGER REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_farmers_location ON farmers(location_id);
CREATE INDEX IF NOT EXISTS idx_farmers_dcs ON farmers(dcs_id);

CREATE TABLE IF NOT EXISTS animals (
  id                      INTEGER PRIMARY KEY,
  animal_code             TEXT NOT NULL UNIQUE,         -- C1, C2 ...
  farmer_id               INTEGER NOT NULL REFERENCES farmers(id),
  animal_type             TEXT NOT NULL CHECK (animal_type IN ('cow','buffalo')),
  tag_number              TEXT,
  name                    TEXT,
  breed                   TEXT,
  age_years               REAL CHECK (age_years IS NULL OR age_years BETWEEN 0 AND 40),
  lactation_number        INTEGER CHECK (lactation_number IS NULL OR lactation_number BETWEEN 0 AND 20),
  days_in_milk            INTEGER CHECK (days_in_milk IS NULL OR days_in_milk BETWEEN 0 AND 1000),
  last_calving_date       TEXT,
  feed_info               TEXT,
  veterinary_observations TEXT,
  health_status           TEXT DEFAULT 'healthy' CHECK (health_status IN ('healthy','under_treatment','sick','dry','pregnant','other')),
  registration_date       TEXT NOT NULL DEFAULT (date('now')),
  status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','sold','deceased')),
  created_by              INTEGER REFERENCES users(id),
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_animals_farmer ON animals(farmer_id);

-- ---------------------------------------------------------------------
-- 7. Collection schedules
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS collection_schedules (
  id                     INTEGER PRIMARY KEY,
  title                  TEXT NOT NULL,
  scope_type             TEXT NOT NULL CHECK (scope_type IN ('location','farmer','animal')),
  location_id            INTEGER NOT NULL REFERENCES locations(id),
  farmer_id              INTEGER REFERENCES farmers(id),
  animal_id              INTEGER REFERENCES animals(id),
  sessions               TEXT NOT NULL DEFAULT 'both' CHECK (sessions IN ('morning','evening','both')),
  start_date             TEXT NOT NULL,
  end_date               TEXT NOT NULL,
  days_of_week           TEXT NOT NULL DEFAULT '1111111',   -- Mon..Sun flags
  expected_sample_type   TEXT,
  assigned_collector_id  INTEGER REFERENCES users(id),
  is_active              INTEGER NOT NULL DEFAULT 1,
  notes                  TEXT,
  created_by             INTEGER REFERENCES users(id),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (end_date >= start_date),
  CHECK (scope_type <> 'farmer' OR farmer_id IS NOT NULL),
  CHECK (scope_type <> 'animal' OR animal_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_sched_dates ON collection_schedules(start_date, end_date);

-- ---------------------------------------------------------------------
-- 8. Milk samples (master record) + pooled-sample sources
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS milk_samples (
  id                   INTEGER PRIMARY KEY,
  sample_code          TEXT NOT NULL UNIQUE,
  client_uuid          TEXT UNIQUE,                  -- idempotency key for offline sync
  sample_purpose       TEXT NOT NULL DEFAULT 'routine' CHECK (sample_purpose IN ('routine','experimental')),
  location_id          INTEGER NOT NULL REFERENCES locations(id),
  dcs_id               INTEGER REFERENCES dcs_centres(id),
  farmer_id            INTEGER REFERENCES farmers(id),
  animal_id            INTEGER REFERENCES animals(id),
  sample_type          TEXT NOT NULL CHECK (sample_type IN ('individual_cow','individual_buffalo','pooled_cow','pooled_buffalo','mixed')),
  collection_date      TEXT NOT NULL,
  session              TEXT NOT NULL CHECK (session IN ('morning','evening')),
  collection_time      TEXT NOT NULL,
  quantity_litres      REAL CHECK (quantity_litres IS NULL OR quantity_litres BETWEEN 0 AND 10000),
  sample_temperature_c REAL CHECK (sample_temperature_c IS NULL OR sample_temperature_c BETWEEN -5 AND 60),
  collector_id         INTEGER NOT NULL REFERENCES users(id),
  collection_route     TEXT,
  container_id         TEXT,
  sample_condition     TEXT DEFAULT 'good' CHECK (sample_condition IN ('good','spilled','curdled','contaminated','leaking','insufficient','other')),
  status               TEXT NOT NULL DEFAULT 'collected' CHECK (status IN ('collected','tested','sent_to_lab','lab_received','lab_reported','verified','flagged','rejected')),
  observations         TEXT,
  gps_lat              REAL,
  gps_lng              REAL,
  schedule_id          INTEGER REFERENCES collection_schedules(id),
  entry_channel        TEXT NOT NULL DEFAULT 'online' CHECK (entry_channel IN ('online','offline_sync','import')),
  verified_by          INTEGER REFERENCES users(id),
  verified_at          TEXT,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- an individual sample must name its animal; pooled/mixed must NOT be pinned to one animal
  CHECK ((sample_type IN ('individual_cow','individual_buffalo') AND animal_id IS NOT NULL)
      OR (sample_type IN ('pooled_cow','pooled_buffalo','mixed') AND animal_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_samples_date ON milk_samples(collection_date, session);
CREATE INDEX IF NOT EXISTS idx_samples_location ON milk_samples(location_id);
CREATE INDEX IF NOT EXISTS idx_samples_farmer ON milk_samples(farmer_id);
CREATE INDEX IF NOT EXISTS idx_samples_animal ON milk_samples(animal_id);
CREATE INDEX IF NOT EXISTS idx_samples_status ON milk_samples(status);
CREATE INDEX IF NOT EXISTS idx_samples_collector ON milk_samples(collector_id);

-- Contributing farmers / animals for pooled or mixed samples (traceability)
CREATE TABLE IF NOT EXISTS sample_sources (
  id                   INTEGER PRIMARY KEY,
  sample_id            INTEGER NOT NULL REFERENCES milk_samples(id),
  farmer_id            INTEGER REFERENCES farmers(id),
  animal_id            INTEGER REFERENCES animals(id),
  source_group         TEXT,
  contribution_litres  REAL,
  notes                TEXT,
  CHECK (farmer_id IS NOT NULL OR animal_id IS NOT NULL OR source_group IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_sources_sample ON sample_sources(sample_id);

-- ---------------------------------------------------------------------
-- Configurable measurement parameters
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parameters (
  id             INTEGER PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  name_gu        TEXT,
  unit           TEXT NOT NULL,
  min_valid      REAL,
  max_valid      REAL,
  decimals       INTEGER NOT NULL DEFAULT 2,
  is_core        INTEGER NOT NULL DEFAULT 0,
  is_active      INTEGER NOT NULL DEFAULT 1,
  display_order  INTEGER NOT NULL DEFAULT 100
);

-- ---------------------------------------------------------------------
-- 10. Instruments (Prompt analysers, lab instruments, other)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS instruments (
  id               INTEGER PRIMARY KEY,
  instrument_code  TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  instrument_type  TEXT NOT NULL CHECK (instrument_type IN ('prompt_analyser','lab_instrument','other')),
  make             TEXT,
  model            TEXT,
  serial_number    TEXT,
  dcs_id           INTEGER REFERENCES dcs_centres(id),
  laboratory_id    INTEGER REFERENCES laboratories(id),
  last_calibrated  TEXT,
  calibration_due  TEXT,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','maintenance')),
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------------
-- 14-15. Laboratories, dispatches, reports
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS laboratories (
  id             INTEGER PRIMARY KEY,
  lab_code       TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  address        TEXT,
  contact        TEXT,
  accreditation  TEXT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS lab_dispatches (
  id                   INTEGER PRIMARY KEY,
  sample_id            INTEGER NOT NULL REFERENCES milk_samples(id),
  laboratory_id        INTEGER NOT NULL REFERENCES laboratories(id),
  lab_sample_id        TEXT,
  dispatched_at        TEXT NOT NULL,
  dispatched_by        INTEGER REFERENCES users(id),
  preservation_method  TEXT,
  transport_temp_c     REAL,
  received_at          TEXT,
  received_by          INTEGER REFERENCES users(id),
  receipt_condition    TEXT,
  status               TEXT NOT NULL DEFAULT 'dispatched' CHECK (status IN ('dispatched','received','reported','rejected')),
  notes                TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_dispatch_sample ON lab_dispatches(sample_id);
CREATE INDEX IF NOT EXISTS idx_dispatch_lab ON lab_dispatches(laboratory_id, status);

CREATE TABLE IF NOT EXISTS lab_reports (
  id                   INTEGER PRIMARY KEY,
  sample_id            INTEGER NOT NULL REFERENCES milk_samples(id),
  dispatch_id          INTEGER REFERENCES lab_dispatches(id),
  laboratory_id        INTEGER NOT NULL REFERENCES laboratories(id),
  lab_sample_id        TEXT,
  report_number        TEXT,
  test_date            TEXT,
  instrument_name      TEXT,
  instrument_id        INTEGER REFERENCES instruments(id),
  testing_method       TEXT,
  lab_operator_id      INTEGER REFERENCES users(id),
  verification_status  TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','verified','rejected','flagged')),
  verified_by          INTEGER REFERENCES users(id),
  verified_at          TEXT,
  notes                TEXT,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_labreports_sample ON lab_reports(sample_id);

-- ---------------------------------------------------------------------
-- 9. Milk measurements — every reading from every source
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS milk_measurements (
  id                   INTEGER PRIMARY KEY,
  client_uuid          TEXT UNIQUE,
  sample_id            INTEGER NOT NULL REFERENCES milk_samples(id),
  parameter_id         INTEGER NOT NULL REFERENCES parameters(id),
  value                REAL NOT NULL,
  unit                 TEXT NOT NULL,
  source               TEXT NOT NULL CHECK (source IN ('prompt_analyser','reference_lab','b469','manual','other_instrument')),
  instrument_id        INTEGER REFERENCES instruments(id),
  lab_report_id        INTEGER REFERENCES lab_reports(id),
  b469_prediction_id   INTEGER,
  test_datetime        TEXT NOT NULL,
  operator_id          INTEGER REFERENCES users(id),
  method               TEXT,
  value_kind           TEXT NOT NULL DEFAULT 'original' CHECK (value_kind IN ('original','corrected','derived')),
  supersedes_id        INTEGER REFERENCES milk_measurements(id),
  correction_reason    TEXT,
  verification_status  TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','verified','rejected','flagged')),
  verified_by          INTEGER REFERENCES users(id),
  verified_at          TEXT,
  import_batch_id      INTEGER,
  entry_channel        TEXT NOT NULL DEFAULT 'online' CHECK (entry_channel IN ('online','offline_sync','import','api')),
  notes                TEXT,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (value_kind = 'original' OR supersedes_id IS NOT NULL OR value_kind = 'derived')
);
CREATE INDEX IF NOT EXISTS idx_meas_sample ON milk_measurements(sample_id);
CREATE INDEX IF NOT EXISTS idx_meas_param_source ON milk_measurements(parameter_id, source);
CREATE INDEX IF NOT EXISTS idx_meas_verif ON milk_measurements(verification_status);

-- Raw measured values can never be changed or removed.
CREATE TRIGGER IF NOT EXISTS trg_meas_no_value_update
BEFORE UPDATE OF value, unit, source, parameter_id, sample_id, test_datetime ON milk_measurements
BEGIN
  SELECT RAISE(ABORT, 'Measured values are immutable; record a correction instead');
END;
CREATE TRIGGER IF NOT EXISTS trg_meas_no_delete
BEFORE DELETE ON milk_measurements
BEGIN
  SELECT RAISE(ABORT, 'Measurements cannot be deleted; reject them instead');
END;

-- Laboratory measurements are the reference-lab subset of milk_measurements.
CREATE VIEW IF NOT EXISTS lab_measurements AS
  SELECT m.*, r.laboratory_id, r.report_number, r.lab_sample_id
  FROM milk_measurements m JOIN lab_reports r ON r.id = m.lab_report_id
  WHERE m.source = 'reference_lab';

-- ---------------------------------------------------------------------
-- 11-13. B469 devices, channel configurations, calibrations, scans
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS b469_channel_configs (
  id                INTEGER PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  name              TEXT NOT NULL,
  sensor            TEXT,
  wavelengths_json  TEXT NOT NULL,            -- JSON array of nm, in channel order
  value_unit        TEXT NOT NULL DEFAULT 'counts',
  notes             TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS b469_devices (
  id                 INTEGER PRIMARY KEY,
  device_code        TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  ble_name           TEXT,
  ble_device_id      TEXT,
  serial_number      TEXT,
  hardware_version   TEXT,
  firmware_version   TEXT,
  channel_config_id  INTEGER NOT NULL REFERENCES b469_channel_configs(id),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','maintenance')),
  last_seen_at       TEXT,
  notes              TEXT,
  created_by         INTEGER REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS b469_calibrations (
  id                     INTEGER PRIMARY KEY,
  device_id              INTEGER NOT NULL REFERENCES b469_devices(id),
  calibrated_at          TEXT NOT NULL,
  calibration_type       TEXT NOT NULL CHECK (calibration_type IN ('dark_reference','white_reference','factory','wavelength','other')),
  reference_values_json  TEXT,
  valid_until            TEXT,
  operator_id            INTEGER REFERENCES users(id),
  notes                  TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS b469_scans (
  id                  INTEGER PRIMARY KEY,
  scan_uuid           TEXT NOT NULL UNIQUE,
  sample_id           INTEGER NOT NULL REFERENCES milk_samples(id),
  device_id           INTEGER NOT NULL REFERENCES b469_devices(id),
  channel_config_id   INTEGER NOT NULL REFERENCES b469_channel_configs(id),
  calibration_id      INTEGER REFERENCES b469_calibrations(id),
  scan_number         INTEGER NOT NULL CHECK (scan_number >= 1),
  repeat_number       INTEGER NOT NULL DEFAULT 1 CHECK (repeat_number >= 1),
  scanned_at          TEXT NOT NULL,
  operator_id         INTEGER REFERENCES users(id),
  firmware_version    TEXT,
  hardware_version    TEXT,
  integration_time_ms REAL,
  gain                TEXT,
  led_mode            TEXT,
  sample_temperature_c REAL,
  acquisition_mode    TEXT NOT NULL CHECK (acquisition_mode IN ('ble','file_import','manual','simulated')),
  is_simulated        INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','failed','flagged','rejected')),
  raw_payload         TEXT,                    -- exactly as received from device / file
  notes               TEXT,
  created_by          INTEGER REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (sample_id, device_id, scan_number, repeat_number)
);
CREATE INDEX IF NOT EXISTS idx_scans_sample ON b469_scans(sample_id);

-- Raw spectral readings: one row per channel, never modified.
CREATE TABLE IF NOT EXISTS b469_spectral_readings (
  id             INTEGER PRIMARY KEY,
  scan_id        INTEGER NOT NULL REFERENCES b469_scans(id),
  channel_index  INTEGER NOT NULL,
  wavelength_nm  REAL NOT NULL,
  raw_value      REAL NOT NULL,
  UNIQUE (scan_id, channel_index)
);
CREATE TRIGGER IF NOT EXISTS trg_spectral_no_update
BEFORE UPDATE ON b469_spectral_readings
BEGIN
  SELECT RAISE(ABORT, 'Raw spectral readings are immutable');
END;
CREATE TRIGGER IF NOT EXISTS trg_spectral_no_delete
BEFORE DELETE ON b469_spectral_readings
BEGIN
  SELECT RAISE(ABORT, 'Raw spectral readings cannot be deleted');
END;

-- Preprocessed spectra: kept apart from raw values.
CREATE TABLE IF NOT EXISTS b469_preprocessed_spectra (
  id           INTEGER PRIMARY KEY,
  scan_id      INTEGER NOT NULL REFERENCES b469_scans(id),
  method       TEXT NOT NULL,               -- e.g. dark_white_reflectance, snv, savgol
  params_json  TEXT,
  values_json  TEXT NOT NULL,               -- JSON array aligned to channel order
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Model predictions: only from an explicitly registered, validated model.
CREATE TABLE IF NOT EXISTS b469_predictions (
  id               INTEGER PRIMARY KEY,
  scan_id          INTEGER NOT NULL REFERENCES b469_scans(id),
  model_name       TEXT NOT NULL,
  model_version    TEXT NOT NULL,
  parameter_id     INTEGER NOT NULL REFERENCES parameters(id),
  predicted_value  REAL NOT NULL,
  unit             TEXT NOT NULL,
  validation_ref   TEXT NOT NULL,           -- reference to the validation record of the model
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------------
-- 17-18. Experimental studies (kept apart from routine collection)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS experimental_studies (
  id                         INTEGER PRIMARY KEY,
  study_code                 TEXT NOT NULL UNIQUE,
  name                       TEXT NOT NULL,
  objective                  TEXT,
  protocol_reference         TEXT NOT NULL,
  protocol_details           TEXT,
  measurement_interval_min   INTEGER CHECK (measurement_interval_min IS NULL OR measurement_interval_min > 0),
  planned_duration_hours     INTEGER,
  start_date                 TEXT,
  end_date                   TEXT,
  status                     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','running','completed','cancelled')),
  approved_by                INTEGER REFERENCES users(id),
  approved_at                TEXT,
  created_by                 INTEGER REFERENCES users(id),
  created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS experimental_samples (
  id                  INTEGER PRIMARY KEY,
  study_id            INTEGER NOT NULL REFERENCES experimental_studies(id),
  sample_id           INTEGER NOT NULL REFERENCES milk_samples(id),
  treatment_group     TEXT NOT NULL,
  treatment_status    TEXT NOT NULL CHECK (treatment_status IN ('treated','untreated')),
  treatment_datetime  TEXT,
  treatment_details   TEXT,
  storage_conditions  TEXT,
  created_by          INTEGER REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (study_id, sample_id)
);

CREATE TABLE IF NOT EXISTS experimental_observations (
  id                   INTEGER PRIMARY KEY,
  study_id             INTEGER NOT NULL REFERENCES experimental_studies(id),
  study_sample_id      INTEGER NOT NULL REFERENCES experimental_samples(id),
  observed_at          TEXT NOT NULL,
  elapsed_hours        REAL,
  repeat_number        INTEGER NOT NULL DEFAULT 1,
  temperature_c        REAL,
  storage_conditions   TEXT,
  parameter_id         INTEGER REFERENCES parameters(id),
  value                REAL,
  unit                 TEXT,
  observation_notes    TEXT,
  operator_id          INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (value IS NULL OR (parameter_id IS NOT NULL AND unit IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_expobs_study ON experimental_observations(study_id, observed_at);

-- ---------------------------------------------------------------------
-- 19. Attachments (photos, lab reports, calibration certificates)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sample_attachments (
  id             INTEGER PRIMARY KEY,
  sample_id      INTEGER REFERENCES milk_samples(id),
  lab_report_id  INTEGER REFERENCES lab_reports(id),
  study_id       INTEGER REFERENCES experimental_studies(id),
  kind           TEXT NOT NULL CHECK (kind IN ('sample_photo','lab_report','calibration','protocol','other')),
  original_name  TEXT NOT NULL,
  stored_name    TEXT NOT NULL UNIQUE,
  mime_type      TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  uploaded_by    INTEGER REFERENCES users(id),
  uploaded_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_attach_sample ON sample_attachments(sample_id);
CREATE INDEX IF NOT EXISTS idx_attach_report ON sample_attachments(lab_report_id);

-- ---------------------------------------------------------------------
-- Data-quality flags raised by rules or by users
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS data_flags (
  id               INTEGER PRIMARY KEY,
  entity_type      TEXT NOT NULL,
  entity_id        INTEGER NOT NULL,
  sample_id        INTEGER REFERENCES milk_samples(id),
  rule_code        TEXT NOT NULL,
  severity         TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','error')),
  message          TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  raised_by        INTEGER REFERENCES users(id),   -- NULL = automated rule
  raised_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_by      INTEGER REFERENCES users(id),
  resolved_at      TEXT,
  resolution_note  TEXT
);
CREATE INDEX IF NOT EXISTS idx_flags_status ON data_flags(status, rule_code);
CREATE INDEX IF NOT EXISTS idx_flags_entity ON data_flags(entity_type, entity_id);

-- ---------------------------------------------------------------------
-- 20. Notifications
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY,
  type         TEXT NOT NULL,
  severity     TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','error')),
  title        TEXT NOT NULL,
  message      TEXT NOT NULL,
  user_id      INTEGER REFERENCES users(id),    -- direct recipient, or
  role_code    TEXT REFERENCES roles(code),     -- every user of a role
  location_id  INTEGER REFERENCES locations(id),
  entity_type  TEXT,
  entity_id    INTEGER,
  link         TEXT,
  dedupe_key   TEXT UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at  TEXT
);
CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id  INTEGER NOT NULL REFERENCES notifications(id),
  user_id          INTEGER NOT NULL REFERENCES users(id),
  read_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (notification_id, user_id)
);

-- ---------------------------------------------------------------------
-- 21. Audit log (append-only)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id      INTEGER REFERENCES users(id),
  action       TEXT NOT NULL,
  entity_type  TEXT,
  entity_id    INTEGER,
  entity_code  TEXT,
  changes_json TEXT,              -- {"field": {"old": x, "new": y}, ...}
  details      TEXT,
  ip           TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at);
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;

-- ---------------------------------------------------------------------
-- 22. Synchronization log (offline devices)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS synchronization_logs (
  id              INTEGER PRIMARY KEY,
  batch_uuid      TEXT,
  client_uuid     TEXT NOT NULL,
  device_label    TEXT,
  user_id         INTEGER REFERENCES users(id),
  entity_type     TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('applied','duplicate','conflict_resolved','error')),
  message         TEXT,
  entity_id       INTEGER,
  payload_json    TEXT,                     -- original payload kept verbatim
  client_created_at TEXT,
  received_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sync_user ON synchronization_logs(user_id, received_at);

-- ---------------------------------------------------------------------
-- Imports, settings and id sequences
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS import_batches (
  id            INTEGER PRIMARY KEY,
  entity        TEXT NOT NULL,
  filename      TEXT,
  rows_total    INTEGER NOT NULL DEFAULT 0,
  rows_ok       INTEGER NOT NULL DEFAULT 0,
  rows_failed   INTEGER NOT NULL DEFAULT 0,
  errors_json   TEXT,
  user_id       INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS id_sequences (
  name        TEXT PRIMARY KEY,
  last_value  INTEGER NOT NULL DEFAULT 0
);
