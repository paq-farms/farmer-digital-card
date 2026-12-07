// Create the first (or an additional) Super Admin.
//   npm run create-admin                      -> prompts for details
//   ADMIN_USERNAME=.. ADMIN_PASSWORD=.. ADMIN_NAME=.. npm run create-admin   (non-interactive)
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { openDb, get, insert, nextSeq } from '../server/lib/db.js';
import { hashPassword, validatePasswordStrength } from '../server/lib/auth.js';
import { config } from '../server/config.js';

openDb();
let { ADMIN_USERNAME: username, ADMIN_PASSWORD: password, ADMIN_NAME: name } = process.env;
if (!username || !password) {
  const rl = readline.createInterface({ input, output });
  console.log(`Creating a Super Admin in the ${config.APP_ENV} database (${config.DB_FILE})`);
  username ||= (await rl.question('Username: ')).trim();
  name ||= (await rl.question('Full name: ')).trim();
  password ||= await rl.question('Password (min 10 chars, letters + numbers): ');
  rl.close();
}
const err = validatePasswordStrength(password);
if (err) { console.error(err); process.exit(1); }
if (get('SELECT 1 AS x FROM users WHERE username = ?', username)) { console.error('Username already exists'); process.exit(1); }
const id = insert('users', { user_code: `U${nextSeq('U')}`, username, full_name: name || username, role_code: 'SUPER_ADMIN', password_hash: hashPassword(password) });
insert('audit_logs', { action: 'create', entity_type: 'users', entity_id: id, entity_code: username, details: 'created by create-admin script' });
console.log(`Super Admin "${username}" created.`);
