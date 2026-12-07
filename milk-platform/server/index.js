import { config } from './config.js';
import { openDb, get } from './lib/db.js';
import { createApp } from './app.js';
import { runQc } from './lib/qc.js';
import { generateNotifications } from './lib/notify.js';
import { backupNow } from './routes/admin.js';

openDb();

const users = get('SELECT COUNT(*) AS n FROM users').n;
if (!users) {
  console.warn('\n  No users exist yet. Create the first Super Admin with:\n    npm run create-admin\n');
}

const app = createApp();
app.listen(config.PORT, config.HOST, () => {
  console.log(`Milk Data Collection & Monitoring Platform`);
  console.log(`  environment : ${config.APP_ENV}${config.IS_DEMO ? '  (DEMO DATA — not project data)' : ''}`);
  console.log(`  database    : ${config.DB_FILE}`);
  console.log(`  listening   : http://${config.HOST}:${config.PORT}`);
});

// background jobs: data-quality rules + notifications every 10 minutes, database backup daily
function jobs() {
  try { runQc(); generateNotifications(); } catch (e) { console.error('background job failed', e); }
}
setTimeout(jobs, 3000);
setInterval(jobs, 10 * 60 * 1000);
if (config.APP_ENV === 'production' && process.env.AUTO_BACKUP !== 'false') {
  setInterval(() => { try { console.log('backup', backupNow()); } catch (e) { console.error('backup failed', e); } }, 24 * 3600 * 1000);
}
