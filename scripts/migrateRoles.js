// Stores every legacy role under the role that replaced it ('editor' becomes 'content-manager').
// The API already reads legacy roles that way, so running this only tidies the stored data.
// Safe to run twice.
//
//   npm run migrate:roles
require('dotenv').config({ quiet: true });

const mongoose = require('mongoose');
const { connectDb } = require('../src/config/db');
const User = require('../src/models/User');
const { LEGACY_ROLES } = require('../src/config/constants');

async function migrateRoles() {
  const changed = {};
  for (const [legacy, current] of Object.entries(LEGACY_ROLES)) {
    const result = await User.updateMany({ role: legacy }, { $set: { role: current } });
    changed[legacy] = result.modifiedCount;
  }
  return changed;
}

async function main() {
  await connectDb();
  const changed = await migrateRoles();
  for (const [legacy, count] of Object.entries(changed)) {
    console.log(`${count} ${legacy} user(s) moved to ${LEGACY_ROLES[legacy]}`);
  }
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { migrateRoles };
