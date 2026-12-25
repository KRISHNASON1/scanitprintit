// Prints a new random admin password and the SQL that sets it, for the Neon SQL Editor.
// It connects to nothing and saves nothing. Run it yourself: anyone who sees the output knows the password.
//   node scripts/admin-password-sql.mjs [username]
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

const username = process.argv[2] ?? 'admin';
if (!/^[\w.@-]{1,100}$/.test(username)) throw new Error('Enter a valid admin username.');
const password = randomBytes(18).toString('base64url');
const hash = await bcrypt.hash(password, 10);

console.log(`
1. Save this new password for "${username}" in your password manager. It is not stored anywhere else:

${password}

2. Run this in the Neon SQL Editor. It should say that 1 row was updated:

UPDATE "User" SET password = '${hash}', "updatedAt" = timezone('UTC', now()) WHERE username = '${username}' AND role = 'PLATFORM_ADMIN';
`);
