// Online, consistent backup of the database (safe while the server is running).
import { openDb } from '../server/lib/db.js';
import { backupNow } from '../server/routes/admin.js';
openDb();
console.log(backupNow());
