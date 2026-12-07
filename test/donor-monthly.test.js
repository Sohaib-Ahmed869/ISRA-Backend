// Signed in checkout, receipts for every payment, monthly gift status from webhooks, and pause,
// resume, cancel and update card from the portal (brief Sections 5, 6.6, 6.7; rules 2 to 4, 10).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('./helpers');
const { captureEmail, stubStripe, makeFund, makeDonor, makeGift } = require('./giving-helpers');
const Donation = require('../src/models/Donation');
const Donor = require('../src/models/Donor');

let ctx;
let general;
let zakat;
before(async () => {
  ctx = await setup();
  general = await makeFund('General Fund');
  zakat = await makeFund('Zakat');
});
after(teardown);

const auth = (req, token) => (token ? req.set('Authorization', `Bearer ${token}`) : req);
const post = (url, token, body = {}) => auth(ctx.request.post(url), token).send(body);
const get = (url, token) => auth(ctx.request.get(url), token);

function checkout(body, token) {
  return post('/api/donations/checkout', token, {
    donor: { name: 'Sara Signed', email: 'typed@test.local', phone: '0400 000 111' },
    items: [{ fund: String(general._id), amount: 3000 }],
    frequency: 'one_off',
    ...body,
  });
}

const sessionId = (res) => res.body.url.split('/').pop();
const receipts = (sent, email) =>
  sent.filter((m) => [].concat(m.to).includes(email) && /receipt/i.test(m.subject));

test('signed in checkout: gift linked, account email used, one Stripe customer reused', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  const sent = captureEmail(t);
  const { donor, token } = await makeDonor('sara@test.local', { firstName: 'Sara' });

  const first = await checkout({}, token).expect(200);
  const second = await checkout({ frequency: 'monthly' }, token).expect(200);

  // The customer is created once, saved on the donor, and passed to both sessions.
  assert.equal(stripe.customers.length, 1);
  const saved = await Donor.findById(donor._id);
  assert.equal(saved.stripeCustomerId, stripe.customers[0].id);
  for (const params of stripe.created) {
    assert.equal(params.customer, saved.stripeCustomerId);
    assert.equal(params.customer_email, undefined);
  }

  const gift = await Donation.findOne({ stripeSessionId: sessionId(first) });
  assert.equal(String(gift.donorAccount), String(donor._id));
  // The account email wins over whatever the form sent.
  assert.equal(gift.donor.email, 'sara@test.local');

  // Paid: it shows on the dashboard straight away.
  await stripe.webhook('checkout.session.completed', stripe.pay(sessionId(first))).expect(200);
  const summary = await get('/api/donor/summary', token).expect(200);
  assert.equal(summary.body.summary.totalGiven, 3000);
  const settled = await get(`/api/donations/session/${sessionId(first)}`).expect(200);
  assert.equal(settled.body.donation.account, 'linked');

  // A signed in monthly gift: receipt with the PDF attached (definition of done).
  await stripe.webhook('checkout.session.completed', stripe.pay(sessionId(second))).expect(200);
  const monthly = await Donation.findOne({ stripeSessionId: sessionId(second) });
  assert.equal(monthly.subscriptionStatus, 'active');
  assert.ok(monthly.nextPaymentAt instanceof Date);
  const mails = receipts(sent, 'sara@test.local');
  assert.equal(mails.length, 2);
  for (const mail of mails) {
    assert.equal(mail.attachments.length, 1);
    assert.equal(mail.attachments[0].contentType, 'application/pdf');
    assert.equal(mail.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  }
});

test('a missing, broken or staff token never blocks a guest donation', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  const staffToken = (
    await ctx.request
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: ctx.PASSWORD })
  ).body.token;

  for (const token of [null, 'not-a-token', staffToken]) {
    const res = await checkout(
      { donor: { name: 'Guest', email: 'guest@test.local' } },
      token,
    ).expect(200);
    const gift = await Donation.findOne({ stripeSessionId: sessionId(res) });
    assert.equal(gift.donorAccount, null);
    assert.equal(gift.donor.email, 'guest@test.local');
  }
  assert.equal(stripe.customers.length, 0);
  assert.equal(stripe.created.at(-1).customer_email, 'guest@test.local');
});

test('thank you page: tells a guest whether an account exists for their email', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  await makeDonor('has-account@test.local', { verified: false });

  const withAccount = await checkout({
    donor: { name: 'A', email: 'has-account@test.local' },
  }).expect(200);
  const without = await checkout({ donor: { name: 'B', email: 'no-account@test.local' } }).expect(
    200,
  );
  stripe.pay(sessionId(withAccount));
  stripe.pay(sessionId(without));

  const a = await get(`/api/donations/session/${sessionId(withAccount)}`).expect(200);
  assert.equal(a.body.donation.account, 'exists');
  const b = await get(`/api/donations/session/${sessionId(without)}`).expect(200);
  assert.equal(b.body.donation.account, 'none');
  assert.equal(b.body.donation.email, 'no-account@test.local');
});

test('every payment gets its own receipt: guest one off, guest monthly and each renewal', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  const sent = captureEmail(t);

  const oneOff = await checkout({
    donor: { name: 'G', email: 'guest-receipts@test.local' },
  }).expect(200);
  const monthly = await checkout({
    donor: { name: 'G', email: 'guest-receipts@test.local' },
    frequency: 'monthly',
    items: [{ fund: String(zakat._id), amount: 2000 }],
  }).expect(200);
  // The thank you page and the webhook both settle the same gift: one receipt (rule 3).
  stripe.pay(sessionId(oneOff));
  await get(`/api/donations/session/${sessionId(oneOff)}`).expect(200);
  await stripe
    .webhook('checkout.session.completed', stripe.sessions.get(sessionId(oneOff)))
    .expect(200);
  const monthlySession = stripe.pay(sessionId(monthly));
  await stripe.webhook('checkout.session.completed', monthlySession).expect(200);
  await get(`/api/donations/session/${sessionId(monthly)}`).expect(200);

  const sub = monthlySession.subscription;
  const periodEnd = Math.floor(Date.now() / 1000) + 31 * 24 * 3600;
  const invoice = (id, reason, extra = {}) => ({
    id,
    subscription: sub,
    billing_reason: reason,
    amount_paid: 2000,
    payment_intent: `pi_${id}`,
    lines: { data: [{ period: { end: periodEnd } }] },
    ...extra,
  });
  await stripe.webhook('invoice.paid', invoice('in_first', 'subscription_create')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_r1', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_r1', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_r2', 'subscription_cycle')).expect(200);

  const gift = await Donation.findOne({ stripeSessionId: sessionId(monthly) });
  // The first invoice only records the payment reference and the next payment date.
  assert.equal(gift.stripePaymentIntentId, 'pi_in_first');
  assert.equal(gift.nextPaymentAt.getTime(), periodEnd * 1000);
  assert.equal(gift.renewals.length, 2);
  const numbers = [gift.receiptNumber, ...gift.renewals.map((renewal) => renewal.receiptNumber)];
  assert.equal(new Set(numbers).size, 3);
  for (const renewal of gift.renewals) {
    assert.match(renewal.receiptNumber, /^ISRA-\d{8}-[0-9A-F]{6}$/);
    assert.equal(renewal.emailStatus, 'sent');
  }

  const mails = receipts(sent, 'guest-receipts@test.local');
  // One off, monthly first payment, two renewals.
  assert.equal(mails.length, 4);
  assert.deepEqual(
    mails.map((mail) => mail.subject.replace('Your donation receipt ', '')).slice(2),
    gift.renewals.map((renewal) => renewal.receiptNumber),
  );
  assert.ok(mails.every((mail) => mail.attachments.length === 1));

  // Refunding one renewal takes only that payment out.
  await stripe
    .webhook('charge.refunded', { payment_intent: 'pi_in_r1', refunded: true })
    .expect(200);
  const refunded = await Donation.findById(gift._id);
  assert.ok(refunded.renewals[0].refundedAt instanceof Date);
  assert.equal(refunded.renewals[1].refundedAt, null);
  assert.equal(refunded.status, 'paid');
});

test('a failed receipt email or PDF never fails the payment', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  const { setTransport } = require('../src/config/email');
  setTransport({
    sendMail: async () => {
      throw new Error('SMTP down');
    },
  });
  t.mock.method(console, 'error', () => {});
  const res = await checkout({ donor: { name: 'G', email: 'smtp-down@test.local' } }).expect(200);
  await stripe.webhook('checkout.session.completed', stripe.pay(sessionId(res))).expect(200);
  const gift = await Donation.findOne({ stripeSessionId: sessionId(res) });
  assert.equal(gift.status, 'paid');
  assert.equal(gift.emailStatus, 'failed');
});

test('webhooks keep the monthly status in step: past due, paused, active, cancelled', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  const sent = captureEmail(t);
  const gift = await makeGift({
    email: 'status@test.local',
    items: [[zakat, 1500]],
    frequency: 'monthly',
  });
  const sub = gift.stripeSubscriptionId;
  const reload = () => Donation.findById(gift._id);
  const changeMails = () =>
    sent.filter((m) => /monthly gift/.test(m.subject)).map((m) => m.subject);

  await stripe
    .webhook('invoice.payment_failed', {
      id: 'in_fail',
      subscription: sub,
      billing_reason: 'subscription_cycle',
    })
    .expect(200);
  assert.equal((await reload()).subscriptionStatus, 'past_due');

  // A successful retry brings it back.
  await stripe
    .webhook('invoice.paid', {
      id: 'in_retry',
      subscription: sub,
      billing_reason: 'subscription_cycle',
      amount_paid: 1500,
    })
    .expect(200);
  assert.equal((await reload()).subscriptionStatus, 'active');

  const periodEnd = Math.floor(Date.now() / 1000) + 10 * 24 * 3600;
  await stripe
    .webhook('customer.subscription.updated', {
      id: sub,
      status: 'active',
      pause_collection: { behavior: 'void' },
      items: { data: [{ current_period_end: periodEnd }] },
    })
    .expect(200);
  let current = await reload();
  assert.equal(current.subscriptionStatus, 'paused');
  assert.equal(current.nextPaymentAt.getTime(), periodEnd * 1000);
  // The same event again changes nothing and sends nothing.
  await stripe
    .webhook('customer.subscription.updated', {
      id: sub,
      status: 'active',
      pause_collection: { behavior: 'void' },
    })
    .expect(200);

  await stripe
    .webhook('customer.subscription.updated', { id: sub, status: 'active', pause_collection: null })
    .expect(200);
  assert.equal((await reload()).subscriptionStatus, 'active');
  await stripe
    .webhook('customer.subscription.updated', {
      id: sub,
      status: 'past_due',
      pause_collection: null,
    })
    .expect(200);
  assert.equal((await reload()).subscriptionStatus, 'past_due');

  await stripe
    .webhook('customer.subscription.deleted', { id: sub, status: 'canceled' })
    .expect(200);
  current = await reload();
  assert.equal(current.subscriptionStatus, 'cancelled');
  assert.equal(current.cancelledBy.by, 'stripe');
  assert.equal(current.nextPaymentAt, null);
  // Cancelled is final.
  await stripe
    .webhook('customer.subscription.updated', { id: sub, status: 'active', pause_collection: null })
    .expect(200);
  assert.equal((await reload()).subscriptionStatus, 'cancelled');

  assert.deepEqual(changeMails(), [
    'Your monthly gift is paused',
    'Your monthly gift has resumed',
    'Your monthly gift is cancelled',
  ]);
});

test('a monthly gift that was never paid is never active, even if Stripe says so (rule 4)', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  const res = await checkout({
    frequency: 'monthly',
    donor: { name: 'U', email: 'unpaid@test.local' },
  }).expect(200);
  const gift = await Donation.findOne({ stripeSessionId: sessionId(res) });
  gift.stripeSubscriptionId = 'sub_unpaid';
  await gift.save();

  await stripe
    .webhook('customer.subscription.updated', { id: 'sub_unpaid', status: 'active' })
    .expect(200);
  await stripe
    .webhook('invoice.payment_failed', {
      id: 'in_x',
      subscription: 'sub_unpaid',
      billing_reason: 'subscription_create',
    })
    .expect(200);
  const after = await Donation.findById(gift._id);
  assert.equal(after.status, 'pending');
  assert.equal(after.subscriptionStatus, null);
});

test('donor pauses, resumes and cancels a monthly gift: Stripe, record and one email each', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  const sent = captureEmail(t);
  const { donor, token } = await makeDonor('manage@test.local');
  const gift = await makeGift({
    email: 'manage@test.local',
    donorAccount: donor._id,
    items: [[general, 2500]],
    frequency: 'monthly',
    stripeCustomerId: 'cus_manage',
  });
  const sub = gift.stripeSubscriptionId;
  const url = (action) => `/api/donor/monthly/${gift._id}/${action}`;

  await post(url('resume'), token).expect(409);
  const paused = await post(url('pause'), token).expect(200);
  assert.equal(paused.body.gift.status, 'paused');
  assert.deepEqual(stripe.updates[0], [sub, { pause_collection: { behavior: 'void' } }]);
  // Stripe's webhook for the same change arrives afterwards: no second email.
  await stripe
    .webhook('customer.subscription.updated', {
      id: sub,
      status: 'active',
      pause_collection: { behavior: 'void' },
    })
    .expect(200);
  await post(url('pause'), token).expect(409);

  const resumed = await post(url('resume'), token).expect(200);
  assert.equal(resumed.body.gift.status, 'active');
  assert.deepEqual(stripe.updates[1], [sub, { pause_collection: '' }]);
  assert.ok(resumed.body.gift.nextPaymentAt);

  const cancelled = await post(url('cancel'), token).expect(200);
  assert.equal(cancelled.body.gift.status, 'cancelled');
  assert.equal(cancelled.body.gift.nextPaymentAt, null);
  assert.deepEqual(stripe.cancels, [sub]);
  await stripe
    .webhook('customer.subscription.deleted', { id: sub, status: 'canceled' })
    .expect(200);
  await post(url('cancel'), token).expect(409);

  const record = await Donation.findById(gift._id);
  assert.equal(record.status, 'paid');
  assert.equal(record.cancelledBy.by, 'donor');
  assert.equal(record.cancelledBy.name, 'Test Donor');

  const mails = sent.filter((m) => /monthly gift/.test(m.subject));
  assert.deepEqual(
    mails.map((m) => m.subject),
    [
      'Your monthly gift is paused',
      'Your monthly gift has resumed',
      'Your monthly gift is cancelled',
    ],
  );
  assert.ok(mails.every((m) => [].concat(m.to).includes('manage@test.local')));
});

test('a one off gift cannot be paused; Stripe errors and missing Stripe are reported', async (t) => {
  const { donor, token } = await makeDonor('errors@test.local');
  const oneOff = await makeGift({
    email: 'errors@test.local',
    donorAccount: donor._id,
    items: [[general, 1000]],
  });
  const monthly = await makeGift({
    email: 'errors@test.local',
    donorAccount: donor._id,
    items: [[general, 1000]],
    frequency: 'monthly',
  });

  // Stripe not configured: 503, nothing changes (rule 10).
  await post(`/api/donor/monthly/${monthly._id}/pause`, token).expect(503);
  await post('/api/donor/billing-portal', token).expect(503);

  stubStripe(t, ctx.request);
  await post(`/api/donor/monthly/${oneOff._id}/pause`, token).expect(409);
  t.mock.method(console, 'error', () => {});
  const { getStripe } = require('../src/config/stripe');
  getStripe().subscriptions.update = async () => {
    throw new Error('Stripe is down');
  };
  await post(`/api/donor/monthly/${monthly._id}/pause`, token).expect(502);
  assert.equal((await Donation.findById(monthly._id)).subscriptionStatus, 'active');
});

test("update card opens Stripe's portal for the donor's customer and returns to /donor/monthly", async (t) => {
  const stripe = stubStripe(t, ctx.request);
  const none = await makeDonor('no-card@test.local');
  await post('/api/donor/billing-portal', none.token).expect(409);

  const { donor, token } = await makeDonor('card@test.local');
  await Donor.updateOne({ _id: donor._id }, { $set: { stripeCustomerId: 'cus_card' } });
  const res = await post('/api/donor/billing-portal', token).expect(200);
  assert.match(res.body.url, /^https:\/\/billing\.stripe\.test\//);
  const params = stripe.portals[0];
  assert.equal(params.customer, 'cus_card');
  assert.equal(params.return_url, 'http://localhost:3000/donor/monthly');
  assert.equal(params.flow_data.type, 'payment_method_update');
  // No token anywhere in the URL (rule 9).
  assert.ok(!res.body.url.includes(token));
});
