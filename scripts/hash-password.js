// scripts/hash-password.js — generate a bcrypt hash for ADMIN_PASSWORD_HASH.
// Usage: node scripts/hash-password.js 'your-password'
import bcrypt from 'bcryptjs';

const pw = process.argv[2];
if (!pw) {
  console.error('Usage: node scripts/hash-password.js <password>');
  process.exit(1);
}
const hash = await bcrypt.hash(pw, 12);
console.log(hash);
