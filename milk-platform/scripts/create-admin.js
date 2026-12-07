// Create the first (or an additional) Super Admin.
//   npm run create-admin                      -> prompts for details
//   ADMIN_USERNAME=.. ADMIN_PASSWORD=.. ADMIN_NAME=.. npm run create-admin   (non-interactive)
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { Writable } from 'node:stream';
import { openDb, get, insert, nextSeq } from '../server/lib/db.js';
import { hashPassword, validatePasswordStrength } from '../server/lib/auth.js';
import { config } from '../server/config.js';

openDb();
let { ADMIN_USERNAME: username, ADMIN_PASSWORD: password, ADMIN_NAME: name } = process.env;
if (!username || !password) {
  // readline writes through this stream; while `muted` is set, typed characters are not echoed
  let muted = false;
  const screen = new Writable({ write(chunk, enc, cb) { if (!muted) output.write(chunk, enc); cb(); } });
  screen.columns = output.columns;
  const rl = readline.createInterface({ input, output: screen, terminal: !!input.isTTY });
  const secret = async (q) => { output.write(q); muted = true; const v = await rl.question(''); muted = false; output.write('\n'); return v; };
  console.log(`Creating a Super Admin in the ${config.APP_ENV} database (${config.DB_FILE})`);
  username ||= (await rl.question('Username (letters, digits, . _ -; no spaces): ')).trim();
  name ||= (await rl.question('Full name: ')).trim();
  if (!password) {
    password = await secret('Password (min 10 chars, letters + numbers, not shown): ');
    if (password !== await secret('Repeat password: ')) { rl.close(); console.error('Passwords do not match'); process.exit(1); }
  }
  rl.close();
}
if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username || '')) { console.error('Username must be 3–40 characters: letters, digits, . _ - (no spaces)'); process.exit(1); }
const err = validatePasswordStrength(password);
if (err) { console.error(err); process.exit(1); }
if (get('SELECT 1 AS x FROM users WHERE username = ?', username)) { console.error('Username already exists'); process.exit(1); }
const id = insert('users', { user_code: `U${nextSeq('U')}`, username, full_name: name || username, role_code: 'SUPER_ADMIN', password_hash: hashPassword(password) });
insert('audit_logs', { action: 'create', entity_type: 'users', entity_id: id, entity_code: username, details: 'created by create-admin script' });
console.log(`Super Admin "${username}" created.`);
