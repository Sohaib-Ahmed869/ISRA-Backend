// Local end to end testing without Atlas: starts an in-memory MongoDB (data kept under .data/),
// seeds a dev admin and the sample content, then starts the API on port 4000.
// FOR LOCAL DEVELOPMENT ONLY. Never run this against staging or production.
require('dotenv').config({ quiet: true });

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const DATA_DIR = path.join(__dirname, '..', '.data');
const DB_PATH = path.join(DATA_DIR, 'mongo');
const SECRET_FILE = path.join(DATA_DIR, 'dev-jwt-secret');
const DEV_ADMIN = { name: 'Local Admin', email: 'admin@isra.local', password: 'isra-local-admin' };

// Kept on disk (git ignored) so a restart does not log the frontend out.
function devJwtSecret() {
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret);
  return secret;
}

async function main() {
  fs.mkdirSync(DB_PATH, { recursive: true });

  const mongod = await MongoMemoryServer.create({
    instance: { dbPath: DB_PATH, storageEngine: 'wiredTiger', dbName: 'isra' },
  });
  // Always the local database, whatever .env says, so dev data never reaches a real one.
  process.env.MONGODB_URI = mongod.getUri('isra');
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = devJwtSecret();

  // Required after the env is ready.
  const { connectDb } = require('../src/config/db');
  const { DEFAULT_PORT } = require('../src/config/constants');
  const User = require('../src/models/User');
  const { seedAdmin } = require('./seedAdmin');
  const { seedContent } = require('./seedContent');
  const app = require('../src/app');

  await connectDb();
  if (!(await User.exists({}))) await seedAdmin(DEV_ADMIN);
  await seedContent();

  const port = process.env.PORT || DEFAULT_PORT;
  const server = app.listen(port, () => {
    console.log('');
    console.log(`ISRA API (in-memory MongoDB) on http://localhost:${port}`);
    console.log(`Data folder:  ${DB_PATH}`);
    console.log(`Dev login:    ${DEV_ADMIN.email} / ${DEV_ADMIN.password}`);
    console.log('');
  });

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    await mongoose.disconnect();
    // Keep the files so the next run starts with the same data.
    await mongod.stop({ doCleanup: false });
    process.exit(0);
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error('dev:memory failed:', err.message);
  process.exit(1);
});
