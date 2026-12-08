const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { setup, teardown } = require('./helpers');
const { setTransport } = require('../src/config/email');
const Donor = require('../src/models/Donor');
const Donation = require('../src/models/Donation');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const PASSWORD = 'donor-password-1';

// Every call comes from its own address so these tests never reach a rate limit; the limits are
// tested in donor-ratelimit.test.js.
let ipCount = 0;
function call(method, url, token) {
  ipCount += 1;
  const req = ctx.request[method](url).set(
    'X-Forwarded-For',
    `10.1.${ipCount >> 8}.${ipCount & 255}`,
  );
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}
const post = (url, body, token) => call('post', url, token).send(body);
const get = (url, token) => call('get', url, token);
const patch = (url, body, token) => call('patch', url, token).send(body);

// Fake SMTP: records every email instead of sending it.
function captureEmail(t) {
  const sent = [];
  process.env.SMTP_USER = 'sender@test.local';
  process.env.SMTP_PASS = 'app-password';
  setTransport({ sendMail: async (message) => sent.push(message) });
  t.after(() => {
    setTransport(null);
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
  });
  return sent;
}

async function waitFor(check, what) {
  for (let i = 0; i < 100; i += 1) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// The latest code emailed to `email`.
async function codeFor(sent, email, after = 0) {
  const message = await waitFor(
    () =>
      sent
        .slice(after)
        .reverse()
        .find((m) => [].concat(m.to).includes(email)),
    `an email to ${email}`,
  );
  return message.html.match(/>(\d{6})</)[1];
}

// No password hash or code field may ever leave the API (rule 9).
function assertClean(res) {
  const text = JSON.stringify(res.body);
  for (const key of ['passwordHash', 'codeHash', 'codePurpose', 'codeExpiresAt', 'codeAttempts']) {
    assert.ok(!text.includes(key), `${key} must not be in the response`);
  }
}

// A token issued a minute ago, as an earlier session would hold.
const oldToken = (donor) =>
  jwt.sign(
    { sub: String(donor._id), type: 'donor', iat: Math.floor(Date.now() / 1000) - 60 },
    process.env.JWT_SECRET,
  );

async function makeDonor(email, { verified = true } = {}) {
  return Donor.create({
    firstName: 'Test',
    lastName: 'Donor',
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    emailVerifiedAt: verified ? new Date() : null,
  });
}

test('register stores a hashed password, emails a code, returns no token', async (t) => {
  const sent = captureEmail(t);
  const res = await post('/api/donor/register', {
    firstName: ' Amina ',
    lastName: 'Rahman',
    email: 'Amina@Test.local',
    password: PASSWORD,
    phone: '0400 111 222',
  }).expect(201);
  assertClean(res);
  assert.equal(res.body.email, 'amina@test.local');
  assert.equal(res.body.token, undefined);

  const code = await codeFor(sent, 'amina@test.local');
  assert.match(sent[0].subject, /verification code/);

  const stored = await Donor.findOne({ email: 'amina@test.local' }).select(
    '+passwordHash +codeHash +codePurpose',
  );
  assert.equal(stored.firstName, 'Amina');
  assert.equal(stored.emailVerifiedAt, null);
  assert.notEqual(stored.passwordHash, PASSWORD);
  assert.ok(await bcrypt.compare(PASSWORD, stored.passwordHash));
  assert.notEqual(stored.codeHash, code);
  assert.equal(stored.codePurpose, 'verify');
});

test('register validates the body', async () => {
  const short = await post('/api/donor/register', {
    firstName: 'A',
    lastName: 'B',
    email: 'short@test.local',
    password: 'short',
  }).expect(400);
  assert.match(short.body.error, /8 characters/);

  await post('/api/donor/register', {
    firstName: 'A',
    lastName: 'B',
    email: 'not-an-email',
    password: PASSWORD,
  }).expect(400);
  await post('/api/donor/register', { email: 'x@test.local', password: PASSWORD }).expect(400);
});

test('an unverified donor can sign in; verify sets emailVerifiedAt and signs in', async (t) => {
  const sent = captureEmail(t);
  await post('/api/donor/register', {
    firstName: 'Bilal',
    lastName: 'Khan',
    email: 'bilal@test.local',
    password: PASSWORD,
  }).expect(201);
  const code = await codeFor(sent, 'bilal@test.local');

  const login = await post('/api/donor/login', {
    email: 'BILAL@test.local',
    password: PASSWORD,
  }).expect(200);
  assertClean(login);
  assert.equal(login.body.donor.emailVerified, false);

  const wrong = code === '000000' ? '111111' : '000000';
  const bad = await post('/api/donor/verify', { email: 'bilal@test.local', code: wrong }).expect(
    400,
  );
  assert.equal(bad.body.error, 'That code is not right or has expired');
  await post('/api/donor/verify', { email: 'nobody@test.local', code }).expect(400);

  const verified = await post('/api/donor/verify', { email: 'bilal@test.local', code }).expect(200);
  assertClean(verified);
  assert.equal(typeof verified.body.token, 'string');
  assert.equal(verified.body.donor.emailVerified, true);
  assert.equal(verified.body.donor.firstName, 'Bilal');

  const me = await get('/api/donor/me', verified.body.token).expect(200);
  assertClean(me);
  assert.equal(me.body.donor.email, 'bilal@test.local');
  assert.equal(me.body.donor.address.country, 'Australia');

  // A used code cannot be used again.
  await post('/api/donor/verify', { email: 'bilal@test.local', code }).expect(400);
});

test('registering a verified email is refused; an unverified one starts again', async (t) => {
  const sent = captureEmail(t);
  await makeDonor('taken@test.local');
  const taken = await post('/api/donor/register', {
    firstName: 'Other',
    lastName: 'Person',
    email: 'taken@test.local',
    password: PASSWORD,
  }).expect(409);
  assert.match(taken.body.error, /already exists/);

  const pending = await makeDonor('pending@test.local', { verified: false });
  const earlier = oldToken(pending);
  await get('/api/donor/me', earlier).expect(200);

  await post('/api/donor/register', {
    firstName: 'New',
    lastName: 'Name',
    email: 'pending@test.local',
    password: 'another-password',
  }).expect(201);
  await codeFor(sent, 'pending@test.local');

  const updated = await Donor.findOne({ email: 'pending@test.local' });
  assert.equal(updated.firstName, 'New');
  assert.equal(await Donor.countDocuments({ email: 'pending@test.local' }), 1);
  // The earlier session is signed out and the new password works.
  await get('/api/donor/me', earlier).expect(401);
  await post('/api/donor/login', {
    email: 'pending@test.local',
    password: 'another-password',
  }).expect(200);
});

test('a code stops working after 5 wrong attempts, and when it expires', async (t) => {
  const sent = captureEmail(t);
  await post('/api/donor/register', {
    firstName: 'Cara',
    lastName: 'Lee',
    email: 'cara@test.local',
    password: PASSWORD,
  }).expect(201);
  let code = await codeFor(sent, 'cara@test.local');
  const wrong = code === '000000' ? '111111' : '000000';

  for (let i = 0; i < 5; i += 1) {
    await post('/api/donor/verify', { email: 'cara@test.local', code: wrong }).expect(400);
  }
  // The right code is useless now.
  await post('/api/donor/verify', { email: 'cara@test.local', code }).expect(400);

  // Resend gives a new code; once expired it fails too.
  const before = sent.length;
  await post('/api/donor/resend-code', { email: 'cara@test.local' }).expect(200);
  code = await codeFor(sent, 'cara@test.local', before);
  await Donor.updateOne(
    { email: 'cara@test.local' },
    { $set: { codeExpiresAt: new Date(Date.now() - 1000) } },
  );
  await post('/api/donor/verify', { email: 'cara@test.local', code }).expect(400);
  const stored = await Donor.findOne({ email: 'cara@test.local' });
  assert.equal(stored.emailVerifiedAt, null);
});

test('resend code answers the same for any email and replaces the old code', async (t) => {
  const sent = captureEmail(t);
  await post('/api/donor/register', {
    firstName: 'Dina',
    lastName: 'Ali',
    email: 'dina@test.local',
    password: PASSWORD,
  }).expect(201);
  const first = await codeFor(sent, 'dina@test.local');

  const before = sent.length;
  const known = await post('/api/donor/resend-code', { email: 'dina@test.local' }).expect(200);
  const unknown = await post('/api/donor/resend-code', { email: 'ghost@test.local' }).expect(200);
  await makeDonor('done@test.local');
  const verified = await post('/api/donor/resend-code', { email: 'done@test.local' }).expect(200);
  assert.deepEqual(known.body, unknown.body);
  assert.deepEqual(known.body, verified.body);

  const second = await codeFor(sent, 'dina@test.local', before);
  // Only the unverified donor got an email.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, before + 1);

  if (first !== second) {
    await post('/api/donor/verify', { email: 'dina@test.local', code: first }).expect(400);
  }
  await post('/api/donor/verify', { email: 'dina@test.local', code: second }).expect(200);
});

test('login rejects a wrong password and an unknown email the same way', async () => {
  await makeDonor('erin@test.local');
  const wrong = await post('/api/donor/login', {
    email: 'erin@test.local',
    password: 'wrong-password',
  }).expect(401);
  const unknown = await post('/api/donor/login', {
    email: 'nobody@test.local',
    password: PASSWORD,
  }).expect(401);
  assert.deepEqual(wrong.body, unknown.body);
  assert.equal(wrong.body.error, 'Invalid email or password');

  const ok = await post('/api/donor/login', {
    email: 'erin@test.local',
    password: PASSWORD,
  }).expect(200);
  assertClean(ok);
  const stored = await Donor.findOne({ email: 'erin@test.local' });
  assert.ok(stored.lastLoginAt instanceof Date);
});

test('forgot and reset password: same answer for any email, old sessions signed out', async (t) => {
  const sent = captureEmail(t);
  const donor = await makeDonor('farah@test.local');
  const earlier = oldToken(donor);

  const before = sent.length;
  const known = await post('/api/donor/forgot-password', { email: 'farah@test.local' }).expect(200);
  const unknown = await post('/api/donor/forgot-password', { email: 'ghost@test.local' }).expect(
    200,
  );
  assert.deepEqual(known.body, unknown.body);
  const code = await codeFor(sent, 'farah@test.local', before);
  assert.match(sent.at(-1).subject, /password reset code/);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, before + 1);

  // A reset code cannot verify an email, and a wrong code changes nothing.
  await post('/api/donor/verify', { email: 'farah@test.local', code }).expect(400);
  const wrong = code === '000000' ? '111111' : '000000';
  await post('/api/donor/reset-password', {
    email: 'farah@test.local',
    code: wrong,
    password: 'brand-new-password',
  }).expect(400);

  const reset = await post('/api/donor/reset-password', {
    email: 'farah@test.local',
    code,
    password: 'brand-new-password',
  }).expect(200);
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.token, undefined);

  await post('/api/donor/login', { email: 'farah@test.local', password: PASSWORD }).expect(401);
  await post('/api/donor/login', {
    email: 'farah@test.local',
    password: 'brand-new-password',
  }).expect(200);
  await get('/api/donor/me', earlier).expect(401);
});

test('a password reset also verifies an unverified email', async (t) => {
  const sent = captureEmail(t);
  await makeDonor('gina@test.local', { verified: false });
  await post('/api/donor/forgot-password', { email: 'gina@test.local' }).expect(200);
  const code = await codeFor(sent, 'gina@test.local');
  await post('/api/donor/reset-password', {
    email: 'gina@test.local',
    code,
    password: 'brand-new-password',
  }).expect(200);
  const stored = await Donor.findOne({ email: 'gina@test.local' });
  assert.ok(stored.emailVerifiedAt instanceof Date);
});

test('profile: only name, phone and address change', async () => {
  const donor = await makeDonor('hana@test.local');
  const login = await post('/api/donor/login', { email: 'hana@test.local', password: PASSWORD });
  const token = login.body.token;

  const res = await patch(
    '/api/donor/me',
    {
      firstName: 'Hana',
      phone: '0400 333 444',
      address: { street: '1 Main St', suburb: 'Auburn', state: 'NSW', postcode: '2144' },
      email: 'hijack@test.local',
      emailVerifiedAt: null,
      passwordHash: 'x',
      stripeCustomerId: 'cus_hijack',
    },
    token,
  ).expect(200);
  assertClean(res);
  assert.equal(res.body.donor.firstName, 'Hana');
  assert.equal(res.body.donor.lastName, 'Donor');
  assert.equal(res.body.donor.email, 'hana@test.local');
  assert.deepEqual(res.body.donor.address, {
    street: '1 Main St',
    suburb: 'Auburn',
    state: 'NSW',
    postcode: '2144',
    country: 'Australia',
  });

  // Sending one address field leaves the others alone.
  const partial = await patch('/api/donor/me', { address: { suburb: 'Lakemba' } }, token).expect(
    200,
  );
  assert.equal(partial.body.donor.address.street, '1 Main St');
  assert.equal(partial.body.donor.address.suburb, 'Lakemba');

  await patch('/api/donor/me', { firstName: '  ' }, token).expect(400);

  const stored = await Donor.findById(donor._id).select('+passwordHash');
  assert.equal(stored.email, 'hana@test.local');
  assert.equal(stored.stripeCustomerId, '');
  assert.ok(stored.emailVerifiedAt instanceof Date);
  assert.ok(await bcrypt.compare(PASSWORD, stored.passwordHash));
});

test('change password needs the current one and signs out other sessions', async () => {
  const donor = await makeDonor('iman@test.local');
  const earlier = oldToken(donor);
  const login = await post('/api/donor/login', { email: 'iman@test.local', password: PASSWORD });

  const wrong = await post(
    '/api/donor/me/password',
    { currentPassword: 'not-it', newPassword: 'brand-new-password' },
    login.body.token,
  ).expect(400);
  assert.equal(wrong.body.error, 'Your current password is not right');

  const changed = await post(
    '/api/donor/me/password',
    { currentPassword: PASSWORD, newPassword: 'brand-new-password' },
    login.body.token,
  ).expect(200);
  assertClean(changed);
  await get('/api/donor/me', changed.body.token).expect(200);
  await get('/api/donor/me', earlier).expect(401);
  await post('/api/donor/login', {
    email: 'iman@test.local',
    password: 'brand-new-password',
  }).expect(200);
});

test('a donor token never passes a CMS route and a staff token is not a donor token', async () => {
  const donor = await makeDonor('jamal@test.local');
  const login = await post('/api/donor/login', { email: 'jamal@test.local', password: PASSWORD });
  const donorToken = login.body.token;

  // Even a donor whose id matches a staff user's id is refused.
  const forged = jwt.sign({ sub: String(ctx.admin._id), type: 'donor' }, process.env.JWT_SECRET);

  for (const url of [
    '/api/auth/me',
    '/api/admin/users',
    '/api/admin/donations',
    '/api/admin/donations/export',
    '/api/admin/funds',
    '/api/admin/settings',
    '/api/admin/submissions',
    '/api/pages',
    '/api/media',
    '/api/admin/events',
  ]) {
    for (const token of [donorToken, forged]) {
      const res = await get(url, token);
      assert.equal(res.status, 401, `${url} must refuse a donor token`);
    }
  }

  const staffToken = (
    await post('/api/auth/login', { email: 'admin@test.local', password: ctx.PASSWORD })
  ).body.token;
  await get('/api/donor/me', staffToken).expect(401);
  await patch('/api/donor/me', { firstName: 'X' }, staffToken).expect(401);
  // A staff token whose id happens to match a donor is still refused.
  const staffShaped = jwt.sign({ sub: String(donor._id), role: 'admin' }, process.env.JWT_SECRET);
  await get('/api/donor/me', staffShaped).expect(401);

  await get('/api/donor/me').expect(401);
  await get('/api/donor/me', 'not-a-token').expect(401);
});

test('donor routes answer 503 when JWT_SECRET is missing', async (t) => {
  await makeDonor('kamal@test.local');
  const secret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  t.after(() => {
    process.env.JWT_SECRET = secret;
  });
  const res = await post('/api/donor/login', { email: 'kamal@test.local', password: PASSWORD });
  assert.equal(res.status, 503);
});

test('Donation has the donor portal fields with empty defaults', async () => {
  const donation = await Donation.create({
    donor: { name: 'Guest', email: 'Guest@Test.local' },
    items: [],
    total: 1000,
    stripeSessionId: 'cs_test_fields',
    renewals: [{ stripeInvoiceId: 'in_1', amount: 1000, paidAt: new Date() }],
  });
  assert.equal(donation.donorAccount, null);
  assert.equal(donation.subscriptionStatus, null);
  assert.equal(donation.nextPaymentAt, null);
  assert.equal(donation.renewals[0].receiptNumber, '');
  assert.equal(donation.renewals[0].emailStatus, 'pending');
  await assert.rejects(
    Donation.create({
      ...donation.toObject(),
      _id: undefined,
      stripeSessionId: 'cs_x',
      subscriptionStatus: 'nope',
    }),
  );

  const indexes = await Donation.collection.indexes();
  assert.ok(indexes.some((index) => index.key['donor.email'] === 1));
  assert.ok(indexes.some((index) => index.key.donorAccount === 1));
});
