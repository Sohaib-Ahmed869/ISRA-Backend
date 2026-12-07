// Rate limits on the donor account routes. In its own file (its own process) so the counters
// start at zero and no other test shares them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { setup, teardown } = require('./helpers');
const Donor = require('../src/models/Donor');
const { RATE_LIMITS } = require('../src/config/constants');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const PASSWORD = 'donor-password-1';
const from = (ip) => (url, body) => ctx.request.post(url).set('X-Forwarded-For', ip).send(body);

// Sends `limit` requests that are allowed through, then checks the next one is refused.
async function expectLimit(send, limit, body) {
  for (let i = 0; i < limit; i += 1) {
    const res = await send(body);
    assert.notEqual(res.status, 429, `request ${i + 1} of ${limit} must not be limited`);
  }
  const blocked = await send(body);
  assert.equal(blocked.status, 429);
  assert.deepEqual(blocked.body, { error: 'Too many requests, please try again later' });
}

test('register, verify, resend code, forgot and reset password are rate limited', async () => {
  const cases = [
    ['/api/donor/register', RATE_LIMITS.donorRegister.limit],
    ['/api/donor/verify', RATE_LIMITS.donorVerify.limit],
    ['/api/donor/resend-code', RATE_LIMITS.donorResendCode.limit],
    ['/api/donor/forgot-password', RATE_LIMITS.donorForgotPassword.limit],
    ['/api/donor/reset-password', RATE_LIMITS.donorResetPassword.limit],
  ];
  for (const [index, [url, limit]] of cases.entries()) {
    // Invalid bodies are cheap and still count.
    const post = from(`10.2.0.${index + 1}`);
    await expectLimit((body) => post(url, body), limit, {});
  }
});

test('the limits are per route: using one up leaves the others open', async () => {
  const post = from('10.3.0.1');
  await expectLimit(
    (body) => post('/api/donor/resend-code', body),
    RATE_LIMITS.donorResendCode.limit,
    { email: 'x@test.local' },
  );
  const other = await post('/api/donor/verify', {});
  assert.equal(other.status, 400);
});

test('donor login counts failed attempts only and is separate from the staff login', async () => {
  await Donor.create({
    firstName: 'Rate',
    lastName: 'Limit',
    email: 'rate@test.local',
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    emailVerifiedAt: new Date(),
  });
  const post = from('10.4.0.1');
  const login = (password) => post('/api/donor/login', { email: 'rate@test.local', password });

  // Successful sign ins never use up the limit.
  for (let i = 0; i < RATE_LIMITS.donorLogin.limit + 5; i += 1) {
    assert.equal((await login(PASSWORD)).status, 200);
  }

  await expectLimit((body) => post('/api/donor/login', body), RATE_LIMITS.donorLogin.limit, {
    email: 'rate@test.local',
    password: 'wrong-password',
  });
  assert.equal((await login(PASSWORD)).status, 429);

  // Staff login from the same address still works.
  const staff = await post('/api/auth/login', {
    email: 'admin@test.local',
    password: ctx.PASSWORD,
  });
  assert.equal(staff.status, 200);
});
