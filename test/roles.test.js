const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('./helpers');
const User = require('../src/models/User');

let ctx;
test.before(async () => {
  ctx = await setup();
});
test.after(teardown);

test('built-in roles open only their own areas', async () => {
  const roles = await ctx.asAdmin.get('/api/admin/roles').expect(200);
  const keys = roles.body.items.map((role) => role.key);
  assert.deepEqual(keys.slice(0, 4), ['admin', 'content-manager', 'moderator', 'finance-manager']);
  assert.ok(roles.body.items.every((role) => role.builtIn));
  // The legacy editor is counted as a content manager.
  assert.equal(roles.body.items.find((role) => role.key === 'content-manager').users, 1);

  const moderator = await User.create({
    name: 'Mo Moderator',
    email: 'mo@test.local',
    passwordHash: 'x',
    role: 'moderator',
  });
  const asModerator = ctx.as(moderator);
  await asModerator.get('/api/admin/events').expect(200);
  await asModerator.get('/api/admin/forms').expect(200);
  await asModerator.get('/api/admin/submissions').expect(200);
  await asModerator.get('/api/media').expect(200);
  await asModerator.get('/api/pages').expect(403);
  await asModerator.get('/api/admin/courses').expect(403);
  await asModerator.get('/api/admin/donations').expect(403);
  await asModerator.get('/api/admin/navigation/header').expect(403);

  // Finance: money only. Receipts are reachable from both the donations and donors screens.
  await ctx.asFinance.get('/api/admin/donations').expect(200);
  await ctx.asFinance.get('/api/admin/donors').expect(200);
  await ctx.asFinance.get('/api/admin/monthly').expect(200);
  await ctx.asFinance.get('/api/admin/funds').expect(200);
  await ctx.asFinance.get('/api/pages').expect(403);
  await ctx.asFinance.get('/api/admin/events').expect(403);
  await ctx.asFinance.get('/api/admin/forms').expect(403);
  await ctx.asFinance.get('/api/admin/users').expect(403);

  // Every staff member picks and uploads pictures; only the media permission removes them.
  await ctx.asFinance.get('/api/media').expect(200);
  await ctx.asFinance.delete('/api/media/0123456789abcdef01234567').expect(403);
});

test('me tells the CMS what the role opens', async () => {
  const me = await ctx.asFinance.get('/api/auth/me').expect(200);
  assert.equal(me.body.user.role, 'finance-manager');
  assert.equal(me.body.user.superAdmin, false);
  assert.deepEqual(me.body.user.permissions, ['donations', 'donors', 'funds']);
});

test('the super admin makes custom roles; changes apply on the next request', async () => {
  await ctx.asEditor
    .post('/api/admin/roles')
    .send({ name: 'X', permissions: ['pages'] })
    .expect(403);
  await ctx.asAdmin.post('/api/admin/roles').send({ name: 'Empty', permissions: [] }).expect(400);
  await ctx.asAdmin
    .post('/api/admin/roles')
    .send({ name: 'Bad', permissions: ['users'] })
    .expect(400);

  const created = await ctx.asAdmin
    .post('/api/admin/roles')
    .send({ name: 'Admissions', description: 'Courses team', permissions: ['courses', 'forms'] })
    .expect(201);
  const role = created.body.role;
  assert.equal(role.key, 'admissions');
  assert.equal(role.builtIn, false);

  // A custom role named like a built-in one gets a key of its own.
  const clash = await ctx.asAdmin
    .post('/api/admin/roles')
    .send({ name: 'Moderator', permissions: ['events'] })
    .expect(201);
  assert.equal(clash.body.role.key, 'moderator-2');

  const user = await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Ana', email: 'ana@test.local', password: 'long-enough-pw', role: 'admissions' })
    .expect(201);
  assert.equal(user.body.user.roleName, 'Admissions');
  const ana = await User.findById(user.body.user.id);
  const asAna = ctx.as(ana);
  await asAna.get('/api/admin/courses').expect(200);
  await asAna.get('/api/admin/events').expect(403);

  // The token is unchanged, but the new permissions apply straight away.
  await ctx.asAdmin
    .put(`/api/admin/roles/${role.id}`)
    .send({ permissions: ['events'] })
    .expect(200);
  await asAna.get('/api/admin/courses').expect(403);
  await asAna.get('/api/admin/events').expect(200);

  // A role in use cannot be removed; an unknown role cannot be given out.
  const busy = await ctx.asAdmin.delete(`/api/admin/roles/${role.id}`).expect(409);
  assert.match(busy.body.error, /1 user has this role/);
  await ctx.asAdmin.put(`/api/admin/users/${ana._id}`).send({ role: 'no-such-role' }).expect(400);
  await ctx.asAdmin.put(`/api/admin/users/${ana._id}`).send({ role: 'moderator' }).expect(200);
  await ctx.asAdmin.delete(`/api/admin/roles/${role.id}`).expect(200);

  const filtered = await ctx.asAdmin.get('/api/admin/users?role=content-manager').expect(200);
  assert.deepEqual(
    filtered.body.items.map((item) => item.email),
    ['editor@test.local'],
  );
});

test('a user whose custom role is gone has no access', async () => {
  const ghost = await User.create({
    name: 'Ghost',
    email: 'ghost@test.local',
    passwordHash: 'x',
    role: 'removed-role',
  });
  const asGhost = ctx.as(ghost);
  const me = await asGhost.get('/api/auth/me').expect(200);
  assert.deepEqual(me.body.user.permissions, []);
  await asGhost.get('/api/media').expect(403);
  await asGhost.get('/api/admin/events').expect(403);
});

test('the super admin revokes and restores a user; a revoked user is signed out at once', async () => {
  const created = await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Rae', email: 'rae@test.local', password: 'long-enough-pw' })
    .expect(201);
  const id = created.body.user.id;
  assert.equal(created.body.user.status, 'active');
  const login = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'rae@test.local', password: 'long-enough-pw' })
    .expect(200);
  const session = (req) => req.set('Authorization', `Bearer ${login.body.token}`);
  await session(ctx.request.get('/api/admin/events')).expect(200);

  // Only the super admin revokes.
  await ctx.asEditor.post(`/api/admin/users/${id}/revoke`).send({}).expect(403);
  const revoked = await ctx.asAdmin
    .post(`/api/admin/users/${id}/revoke`)
    .send({ reason: 'Left the team' })
    .expect(200);
  assert.equal(revoked.body.user.status, 'revoked');
  assert.equal(revoked.body.user.revokedBy.name, 'Ada Admin');
  assert.equal(revoked.body.user.revokeReason, 'Left the team');
  await ctx.asAdmin.post(`/api/admin/users/${id}/revoke`).send({}).expect(409);

  // The open session ends, and signing in again is refused with a clear message.
  const gone = await session(ctx.request.get('/api/admin/events')).expect(401);
  assert.match(gone.body.error, /no longer has access/);
  const refused = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'rae@test.local', password: 'long-enough-pw' })
    .expect(403);
  assert.match(refused.body.error, /no longer has access/);
  // A wrong password still says only that.
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'rae@test.local', password: 'wrong-password' })
    .expect(401);

  const list = await ctx.asAdmin.get('/api/admin/users?status=revoked').expect(200);
  assert.deepEqual(
    list.body.items.map((item) => item.email),
    ['rae@test.local'],
  );

  await ctx.asAdmin.post(`/api/admin/users/${id}/restore`).expect(200);
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'rae@test.local', password: 'long-enough-pw' })
    .expect(200);
});

test('nobody revokes themselves or the last super admin; a reset password ends old sessions', async () => {
  await ctx.asAdmin.post(`/api/admin/users/${ctx.admin._id}/revoke`).send({}).expect(409);

  const second = await ctx.asAdmin
    .post('/api/admin/users')
    .send({ name: 'Sam', email: 'sam@test.local', password: 'long-enough-pw', role: 'admin' })
    .expect(201);
  const sam = await User.findById(second.body.user.id);
  // Sam revokes Ada: allowed while Sam is a super admin with access.
  await ctx.as(sam).post(`/api/admin/users/${ctx.admin._id}/revoke`).send({}).expect(200);
  // Now Sam is the last super admin with access and cannot be revoked or demoted.
  await ctx.asAdmin.get('/api/admin/users').expect(401);
  await ctx.as(sam).post(`/api/admin/users/${ctx.admin._id}/restore`).expect(200);
  const blocked = await ctx.asAdmin.post(`/api/admin/users/${sam._id}/revoke`).send({}).expect(200);
  assert.equal(blocked.body.user.status, 'revoked');
  const last = await ctx.as(sam).get('/api/admin/users').expect(401);
  assert.match(last.body.error, /no longer has access/);
  await ctx.asAdmin.post(`/api/admin/users/${sam._id}/restore`).expect(200);
  await ctx.asAdmin.delete(`/api/admin/users/${sam._id}`).expect(200);
  const lastAdmin = await ctx.asAdmin.post(`/api/admin/users/${ctx.admin._id}/revoke`).send({});
  assert.equal(lastAdmin.status, 409);

  // A password set by the super admin signs that person out; a fresh sign in works.
  const login = await ctx.request
    .post('/api/auth/login')
    .send({ email: 'finance@test.local', password: ctx.PASSWORD })
    .expect(200);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await ctx.asAdmin
    .put(`/api/admin/users/${ctx.finance._id}`)
    .send({ password: 'brand-new-password' })
    .expect(200);
  await ctx.request
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${login.body.token}`)
    .expect(401);
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'finance@test.local', password: 'brand-new-password' })
    .expect(200);
});
