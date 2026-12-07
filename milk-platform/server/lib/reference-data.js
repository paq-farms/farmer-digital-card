// Static reference data seeded into every database (production, demo, test).

export const ROLES = [
  { code: 'SUPER_ADMIN', name: 'Super Admin (SAPL)', description: 'Complete application control', scope_kind: 'all' },
  { code: 'BANAS_ADMIN', name: 'Banas Dairy Administrator', description: 'Manage assigned locations, DCS centres and collection teams', scope_kind: 'location' },
  { code: 'AHC_VET', name: 'AHC / Veterinary Team', description: 'Register farmers and animals, plan sampling', scope_kind: 'location' },
  { code: 'COLLECTOR', name: 'Milk Collector', description: 'Record sample collection and analyser readings', scope_kind: 'location' },
  { code: 'DCS_OPERATOR', name: 'DCS Operator', description: 'Enter and verify analyser readings at the collection centre', scope_kind: 'location' },
  { code: 'LAB_OPERATOR', name: 'Laboratory Operator', description: 'Receive samples, upload reference reports and lab readings', scope_kind: 'laboratory' },
  { code: 'DATA_ANALYST', name: 'SAPL Data Analyst', description: 'Access datasets, B469 spectral data and analysis', scope_kind: 'all' },
  { code: 'PROJECT_MANAGER', name: 'Project Manager', description: 'Monitor project progress and reports', scope_kind: 'all' },
];

// Permission matrix. Enforced by the API (requirePerm) and mirrored in the UI.
const P = {
  'users.manage': ['SUPER_ADMIN'],
  'users.manage_team': ['SUPER_ADMIN', 'BANAS_ADMIN'],
  'settings.manage': ['SUPER_ADMIN'],
  'audit.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'PROJECT_MANAGER'],

  'master.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET', 'COLLECTOR', 'DCS_OPERATOR', 'LAB_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER'],
  'locations.write': ['SUPER_ADMIN', 'BANAS_ADMIN'],
  'farmers.write': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET'],
  'animals.write': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET'],
  'import.master': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET'],

  'samples.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET', 'COLLECTOR', 'DCS_OPERATOR', 'LAB_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER'],
  'samples.create': ['SUPER_ADMIN', 'BANAS_ADMIN', 'COLLECTOR', 'DCS_OPERATOR'],
  'samples.update': ['SUPER_ADMIN', 'BANAS_ADMIN', 'COLLECTOR', 'DCS_OPERATOR'],
  'samples.status': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'LAB_OPERATOR'],
  'samples.verify': ['SUPER_ADMIN', 'BANAS_ADMIN'],
  'samples.photo': ['SUPER_ADMIN', 'BANAS_ADMIN', 'COLLECTOR', 'DCS_OPERATOR'],

  'measurements.create': ['SUPER_ADMIN', 'BANAS_ADMIN', 'COLLECTOR', 'DCS_OPERATOR'],
  'measurements.verify': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR'],
  'measurements.correct': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'LAB_OPERATOR'],
  'measurements.import': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'LAB_OPERATOR'],
  'instruments.manage': ['SUPER_ADMIN', 'BANAS_ADMIN'],
  'parameters.manage': ['SUPER_ADMIN'],

  'b469.read': ['SUPER_ADMIN', 'DATA_ANALYST', 'PROJECT_MANAGER', 'BANAS_ADMIN', 'DCS_OPERATOR', 'COLLECTOR'],
  'b469.raw': ['SUPER_ADMIN', 'DATA_ANALYST'],
  'b469.scan': ['SUPER_ADMIN', 'DATA_ANALYST', 'DCS_OPERATOR', 'COLLECTOR'],
  'b469.devices': ['SUPER_ADMIN', 'DATA_ANALYST'],
  'b469.process': ['SUPER_ADMIN', 'DATA_ANALYST'],

  'labs.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'LAB_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER', 'DCS_OPERATOR'],
  'labs.manage': ['SUPER_ADMIN'],
  'labs.dispatch': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'COLLECTOR'],
  'labs.receive': ['SUPER_ADMIN', 'LAB_OPERATOR'],
  'labs.report': ['SUPER_ADMIN', 'LAB_OPERATOR'],
  'labs.verify': ['SUPER_ADMIN', 'LAB_OPERATOR'],

  'studies.read': ['SUPER_ADMIN', 'DATA_ANALYST', 'PROJECT_MANAGER', 'LAB_OPERATOR'],
  'studies.protocol': ['SUPER_ADMIN'],
  'studies.record': ['SUPER_ADMIN', 'DATA_ANALYST', 'LAB_OPERATOR'],

  'schedules.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET', 'COLLECTOR', 'DCS_OPERATOR', 'PROJECT_MANAGER'],
  'schedules.manage': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET'],

  'dashboard.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET', 'COLLECTOR', 'DCS_OPERATOR', 'LAB_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER'],
  'qc.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER', 'LAB_OPERATOR'],
  'qc.flag': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DCS_OPERATOR', 'DATA_ANALYST', 'LAB_OPERATOR'],
  'qc.resolve': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DATA_ANALYST'],
  'analytics.read': ['SUPER_ADMIN', 'DATA_ANALYST', 'PROJECT_MANAGER', 'BANAS_ADMIN'],
  'reports.read': ['SUPER_ADMIN', 'BANAS_ADMIN', 'DATA_ANALYST', 'PROJECT_MANAGER', 'LAB_OPERATOR', 'DCS_OPERATOR'],
  'export.datasets': ['SUPER_ADMIN', 'DATA_ANALYST'],
  'notifications.manage': ['SUPER_ADMIN'],
  'backup.run': ['SUPER_ADMIN'],
};

export const PERMISSIONS = P;
export function permissionsFor(role) {
  return Object.keys(P).filter((k) => P[k].includes(role));
}

export const PARAMETERS = [
  { code: 'fat', name: 'Fat', name_gu: 'ફેટ', unit: '%', min: 0, max: 15, decimals: 2, core: true },
  { code: 'snf', name: 'SNF', name_gu: 'એસ.એન.એફ.', unit: '%', min: 4, max: 13, decimals: 2, core: true },
  { code: 'protein', name: 'Protein', name_gu: 'પ્રોટીન', unit: '%', min: 1.5, max: 7, decimals: 2, core: true },
  { code: 'lactose', name: 'Lactose', name_gu: 'લેક્ટોઝ', unit: '%', min: 2, max: 7, decimals: 2, core: true },
  { code: 'density', name: 'Density', name_gu: 'ઘનતા', unit: 'kg/m³', min: 1010, max: 1050, decimals: 1, core: true },
  { code: 'added_water', name: 'Added water', name_gu: 'ઉમેરેલું પાણી', unit: '%', min: 0, max: 100, decimals: 2, core: true },
  { code: 'temperature', name: 'Temperature', name_gu: 'તાપમાન', unit: '°C', min: -5, max: 60, decimals: 1, core: true },
  { code: 'freezing_point', name: 'Freezing point', name_gu: 'ઠારબિંદુ', unit: '°C', min: -0.8, max: -0.3, decimals: 3, core: true },
  { code: 'conductivity', name: 'Conductivity', name_gu: 'વિદ્યુત વાહકતા', unit: 'mS/cm', min: 1, max: 15, decimals: 2, core: true },
  { code: 'ph', name: 'pH', name_gu: 'પીએચ', unit: 'pH', min: 5, max: 8.5, decimals: 2, core: true },
  { code: 'total_solids', name: 'Total solids', name_gu: 'કુલ ઘન પદાર્થો', unit: '%', min: 6, max: 28, decimals: 2, core: false },
  { code: 'acidity', name: 'Acidity (as lactic acid)', name_gu: 'એસિડિટી', unit: '% LA', min: 0.05, max: 0.5, decimals: 3, core: false },
];

export const TRIAD_18 = {
  code: 'AS7265X_18',
  name: 'SparkFun Triad AS7265x — 18 channel prototype',
  sensor: 'AMS AS72651/AS72652/AS72653',
  wavelengths: [410, 435, 460, 485, 510, 535, 560, 585, 610, 645, 680, 705, 730, 760, 810, 860, 900, 940],
  unit: 'counts',
  notes: 'Initial B469 prototype. Raw channel values stored as received.',
};

export const DEFAULT_SETTINGS = {
  organisation: {
    project_name: 'Milk Data Collection & Monitoring Platform',
    project_subtitle: 'Banas Dairy Milk Quality Analysis Project',
    partners: ['Banas Dairy', 'Sah Astitva Private Limited (SAPL)'],
  },
  sessions: { morning: { from: '03:00', to: '11:59' }, evening: { from: '12:00', to: '23:59' } },
  sample_rules: {
    require_temperature: false,
    require_quantity: false,
  },
  thresholds: {
    analyser_pending_hours: 6,
    b469_pending_hours: 24,
    lab_report_overdue_days: 5,
    verification_pending_hours: 48,
  },
  notifications: {
    missing_collection: { enabled: true, roles: ['BANAS_ADMIN', 'COLLECTOR', 'PROJECT_MANAGER'] },
    pending_analyser: { enabled: true, roles: ['DCS_OPERATOR', 'COLLECTOR', 'BANAS_ADMIN'] },
    pending_b469: { enabled: true, roles: ['DATA_ANALYST', 'DCS_OPERATOR'] },
    lab_report_missing: { enabled: true, roles: ['LAB_OPERATOR', 'SUPER_ADMIN'] },
    invalid_data: { enabled: true, roles: ['SUPER_ADMIN', 'DATA_ANALYST', 'BANAS_ADMIN'] },
    pending_verification: { enabled: true, roles: ['BANAS_ADMIN', 'SUPER_ADMIN'] },
    sync_failure: { enabled: true, roles: ['SUPER_ADMIN'] },
  },
  // B469 Bluetooth LE profile. Left blank until the device firmware publishes its GATT profile;
  // the app then reports BLE as "not configured" rather than pretending to connect.
  b469_ble: {
    service_uuid: '',
    spectral_characteristic_uuid: '',
    control_characteristic_uuid: '',
    start_scan_command: '',
    payload_format: 'csv',
    name_prefix: 'B469',
  },
};
