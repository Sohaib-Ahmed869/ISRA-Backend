const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { PERMISSIONS } = require('../src/config/constants');
const { setup, teardown } = require('./helpers');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

test('health: liveness, readiness with a database ping, exact paths only', async (t) => {
  for (const path of ['/health', '/api/health']) {
    const live = await ctx.request.get(path).expect(200);
    assert.deepEqual(live.body, { ok: true });
    const ready = await ctx.request.get(`${path}/ready`).expect(200);
    assert.deepEqual(ready.body, { status: 'ok', mongo: 'ok' });
  }
  await ctx.request.get('/health/anything-else').expect(404);
  await ctx.request.get('/api/health/ready/more').expect(404);

  // A failing or hanging ping is 503 with a short code and no error message.
  const db = mongoose.connection.db;
  t.mock.method(db, 'admin', () => ({ ping: () => Promise.reject(new Error('secret detail')) }));
  const failed = await ctx.request.get('/health/ready').expect(503);
  assert.deepEqual(failed.body, { status: 'degraded', mongo: 'fail' });
  db.admin.mock.mockImplementation(() => ({ ping: () => new Promise(() => {}) }));
  const slow = await ctx.request.get('/health/ready').expect(503);
  assert.deepEqual(slow.body, { status: 'degraded', mongo: 'timeout' });
  // Liveness never touches the database.
  await ctx.request.get('/health').expect(200);
});

test('unknown routes and bad JSON leave as { error }', async () => {
  const missing = await ctx.request.get('/api/nope').expect(404);
  assert.deepEqual(missing.body, { error: 'Not found' });

  const bad = await ctx.request
    .post('/api/auth/login')
    .set('Content-Type', 'application/json')
    .send('{"email":')
    .expect(400);
  assert.equal(typeof bad.body.error, 'string');
});

test('CORS allows the frontend origin and the auth headers', async () => {
  const res = await ctx.request
    .options('/api/settings')
    .set('Origin', 'http://localhost:3000')
    .set('Access-Control-Request-Method', 'GET')
    .expect(204);
  assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:3000');
  assert.equal(res.headers['access-control-allow-headers'], 'Authorization,Content-Type');
});

test('login returns a token and the user, me returns the user', async () => {
  const login = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'Admin@Test.local', password: ctx.PASSWORD })
    .expect(200);
  assert.equal(typeof login.body.token, 'string');
  assert.deepEqual(login.body.user, {
    id: String(ctx.admin._id),
    name: 'Ada Admin',
    email: 'admin@test.local',
    role: 'admin',
    roleName: 'Super admin',
    superAdmin: true,
    permissions: PERMISSIONS,
  });

  const me = await ctx.request
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${login.body.token}`)
    .expect(200);
  assert.deepEqual(me.body.user, login.body.user);
});

test('login rejects a wrong password and validates the body', async () => {
  const wrong = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'admin@test.local', password: 'nope' })
    .expect(401);
  assert.equal(wrong.body.error, 'Invalid email or password');

  const empty = await ctx.request.post('/api/auth/login').send({}).expect(400);
  assert.match(empty.body.error, /email/);
});

test('me needs a valid bearer token', async () => {
  await ctx.request.get('/api/auth/me').expect(401);
  const res = await ctx.request
    .get('/api/auth/me')
    .set('Authorization', 'Bearer not-a-token')
    .expect(401);
  assert.equal(res.body.error, 'Invalid or expired token');
});

test('admin routes need a token', async () => {
  for (const url of [
    '/api/pages',
    '/api/admin/events',
    '/api/admin/users',
    '/api/admin/settings',
    '/api/admin/donations',
    '/api/media',
  ]) {
    await ctx.request.get(url).expect(401);
  }
});

test('a legacy editor is a content manager: content yes, users, settings and money no', async () => {
  await ctx.asEditor.get('/api/admin/users').expect(403);
  await ctx.asEditor.get('/api/admin/roles').expect(403);
  await ctx.asEditor.put('/api/admin/settings').send({ footerNote: 'x' }).expect(403);
  await ctx.asEditor.get('/api/admin/redirects').expect(403);
  await ctx.asEditor.post('/api/admin/redirects').send({ from: '/a', to: '/b' }).expect(403);
  await ctx.asEditor.get('/api/admin/donations').expect(403);
  await ctx.asEditor.get('/api/admin/donors').expect(403);
  await ctx.asEditor.get('/api/admin/funds').expect(403);

  // ...but they do manage content and the menus.
  await ctx.asEditor.get('/api/pages').expect(200);
  await ctx.asEditor.get('/api/admin/events').expect(200);
  await ctx.asEditor.get('/api/admin/forms').expect(200);
  await ctx.asEditor.get('/api/admin/navigation/header').expect(200);
});

test('admin manages users; passwordHash never leaves the API', async () => {
  const created = await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'New Editor', email: 'New@Test.local', password: 'long-enough-pw' })
    .expect(201);
  const user = created.body.user;
  assert.equal(user.email, 'new@test.local');
  assert.equal(user.role, 'content-manager');
  assert.equal(user.roleName, 'Content manager');
  assert.equal(typeof user.id, 'string');
  assert.equal(user._id, undefined);
  assert.equal(user.__v, undefined);
  assert.equal(user.passwordHash, undefined);

  // The new user can log in.
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'new@test.local', password: 'long-enough-pw' })
    .expect(200);

  // Duplicate email and short password are rejected.
  await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Dup', email: 'new@test.local', password: 'long-enough-pw' })
    .expect(409);
  await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Short', email: 'short@test.local', password: 'abc' })
    .expect(400);

  const list = await ctx.asAdmin.get('/api/admin/users?search=new').expect(200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.page, 1);
  assert.equal(list.body.pages, 1);
  assert.equal(list.body.items[0].passwordHash, undefined);

  const updated = await ctx.asAdmin
    .put(`/api/admin/users/${user.id}`)
    .send({ role: 'admin', password: 'another-long-pw' })
    .expect(200);
  assert.equal(updated.body.user.role, 'admin');
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'new@test.local', password: 'another-long-pw' })
    .expect(200);

  await ctx.asAdmin.delete(`/api/admin/users/${user.id}`).expect(200);
  await ctx.asAdmin.get(`/api/admin/users/${user.id}`).expect(404);
});

test('an admin cannot delete themselves or demote the last admin', async () => {
  await ctx.asAdmin.delete(`/api/admin/users/${ctx.admin._id}`).expect(409);
  const res = await ctx.asAdmin
    .put(`/api/admin/users/${ctx.admin._id}`)
    .send({ role: 'content-manager' })
    .expect(409);
  assert.match(res.body.error, /last super admin/);
});

test('a token for a deleted user stops working', async () => {
  const created = await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Temp', email: 'temp@test.local', password: 'long-enough-pw' })
    .expect(201);
  const login = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'temp@test.local', password: 'long-enough-pw' })
    .expect(200);
  await ctx.asAdmin.delete(`/api/admin/users/${created.body.user.id}`).expect(200);
  await ctx.request
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${login.body.token}`)
    .expect(401);
});
