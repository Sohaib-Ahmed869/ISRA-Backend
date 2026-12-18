// Shared test setup: an in-memory MongoDB, the express app, a super admin, a legacy editor (read
// as a content manager) and a finance manager.
// Every credential style variable is cleared so the tests never touch a real service.
for (const name of [
  'MONGODB_URI',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_REGION',
  'AWS_S3_BUCKET',
  'SMTP_USER',
  'SMTP_PASS',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'RECAPTCHA_SECRET_KEY',
  'REVALIDATE_SECRET',
  'FRONTEND_URL',
  'CALCITE_WATCH_TOKEN',
]) {
  delete process.env[name];
}
process.env.JWT_SECRET = 'test-only-secret';

const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const supertest = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const { signToken } = require('../src/middleware/auth');

const PASSWORD = 'correct-horse-battery';
let mongod;

async function setup() {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri('isra-test'));
  // Wait for every index (unique and text) before the first request.
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));

  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const admin = await User.create({
    name: 'Ada Admin',
    email: 'admin@test.local',
    passwordHash,
    role: 'admin',
  });
  const editor = await User.create({
    name: 'Eddie Editor',
    email: 'editor@test.local',
    passwordHash,
    role: 'editor',
  });
  const finance = await User.create({
    name: 'Fay Finance',
    email: 'finance@test.local',
    passwordHash,
    role: 'finance-manager',
  });

  const request = supertest(app);
  const as = (user) => {
    const header = `Bearer ${signToken(user)}`;
    const call = (method) => (url) => request[method](url).set('Authorization', header);
    return {
      get: call('get'),
      post: call('post'),
      put: call('put'),
      patch: call('patch'),
      delete: call('delete'),
    };
  };

  return {
    request,
    admin,
    editor,
    finance,
    asAdmin: as(admin),
    asEditor: as(editor),
    asFinance: as(finance),
    as,
    PASSWORD,
  };
}

async function teardown() {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
}

// Replaces global fetch for one test and records the calls.
function stubFetch(t, respond = () => ({ ok: true, status: 200, json: async () => ({}) })) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return respond(url, options);
  };
  t.after(() => {
    global.fetch = original;
  });
  return calls;
}

module.exports = { setup, teardown, stubFetch };
