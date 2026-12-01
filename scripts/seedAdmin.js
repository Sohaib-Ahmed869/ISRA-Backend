// Seeds (or resets) the first admin user. Safe to run twice: the user is matched by email.
//
//   PowerShell:  $env:SEED_ADMIN_EMAIL='you@example.com'; $env:SEED_ADMIN_PASSWORD='...'; npm run seed:admin
//   bash:        SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD=... npm run seed:admin
//
// The two SEED_ADMIN_* values are read from the shell at run time only. They do not belong in .env.
require('dotenv').config({ quiet: true });

const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { connectDb } = require('../src/config/db');
const User = require('../src/models/User');
const { BCRYPT_ROUNDS, MIN_PASSWORD_LENGTH } = require('../src/config/constants');

async function seedAdmin({ email, password, name = 'ISRA Admin' }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const existing = await User.findOne({ email: email.toLowerCase() });
  if (existing) {
    existing.passwordHash = passwordHash;
    existing.role = 'admin';
    await existing.save();
    return { user: existing, created: false };
  }
  const user = await User.create({ name, email, passwordHash, role: 'admin' });
  return { user, created: true };
}

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL || '').trim();
  const password = process.env.SEED_ADMIN_PASSWORD || '';
  if (!email || !password) {
    console.error(
      'Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in your shell before running npm run seed:admin.',
    );
    process.exit(1);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`SEED_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    process.exit(1);
  }

  await connectDb();
  const { user, created } = await seedAdmin({ email, password });
  console.log(`${created ? 'Created' : 'Updated'} admin ${user.email}`);
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('seed:admin failed:', err.message);
    process.exit(1);
  });
}

module.exports = { seedAdmin };
