const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Stripe = require('stripe');
const { setup, teardown, stubFetch } = require('./helpers');
const { setStripeClient } = require('../src/config/stripe');
const { setTransport } = require('../src/config/email');
const Donation = require('../src/models/Donation');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const WEBHOOK_SECRET = 'whsec_test_only';
// Session ids must stay unique across tests, like real ones.
let sessionCount = 0;
const donor = { name: 'Fatima Noor', email: 'Fatima@Test.local', phone: '0400 000 000' };

// A real Stripe client (so webhook signatures are really verified) with the two network calls
// replaced. Nothing ever reaches Stripe.
function stubStripe(t) {
  const stripe = new Stripe('sk_test_stubbed');
  const state = { created: [], sessions: new Map(), retrieved: 0 };

  stripe.checkout.sessions.create = async (params) => {
    sessionCount += 1;
    const id = `cs_test_${sessionCount}`;
    const session = {
      id,
      url: `https://checkout.stripe.test/pay/${id}`,
      livemode: false,
      mode: params.mode,
      payment_status: 'unpaid',
      payment_intent: null,
      subscription: null,
      customer: null,
      metadata: params.metadata,
    };
    state.created.push(params);
    state.sessions.set(id, session);
    return session;
  };
  stripe.checkout.sessions.retrieve = async (id) => {
    state.retrieved += 1;
    const session = state.sessions.get(id);
    if (!session) throw new Error(`No such checkout session: ${id}`);
    return session;
  };

  // The donor pays on Stripe's hosted page.
  state.pay = (id) => {
    const session = state.sessions.get(id);
    session.payment_status = 'paid';
    session.customer = 'cus_test_1';
    if (session.mode === 'subscription') session.subscription = `sub_${id}`;
    else session.payment_intent = `pi_${id}`;
    return session;
  };

  state.webhook = (type, object, { secret = WEBHOOK_SECRET } = {}) => {
    const payload = JSON.stringify({ id: `evt_${Date.now()}`, type, data: { object } });
    return ctx.request
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', stripe.webhooks.generateTestHeaderString({ payload, secret }))
      .send(payload);
  };

  const sent = [];
  process.env.STRIPE_SECRET_KEY = 'sk_test_stubbed';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.SMTP_USER = 'sender@test.local';
  process.env.SMTP_PASS = 'app-password';
  setStripeClient(stripe);
  setTransport({ sendMail: async (message) => sent.push(message) });
  t.after(() => {
    setStripeClient(null);
    setTransport(null);
    for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SMTP_USER', 'SMTP_PASS']) {
      delete process.env[name];
    }
  });
  return { ...state, state, sent };
}

const sessionIdFrom = (url) => url.split('/').pop();
const checkout = (body) => ctx.request.post('/api/donations/checkout').send(body);

let general;
let zakat;
let closed;

test('funds: admin CRUD; the public list shows active funds in order', async () => {
  const a = await ctx.asFinance
    .post('/api/admin/funds')
    .send({ name: 'Zakat', order: 2 })
    .expect(201);
  const b = await ctx.asFinance
    .post('/api/admin/funds')
    .send({ name: 'General Fund', order: 1, description: 'Where needed most' })
    .expect(201);
  const c = await ctx.asFinance
    .post('/api/admin/funds')
    .send({ name: 'Closed Appeal', order: 0, active: false })
    .expect(201);
  zakat = a.body.fund;
  general = b.body.fund;
  closed = c.body.fund;
  assert.equal(general.slug, 'general-fund');
  assert.equal(general.active, true);

  const pub = await ctx.request.get('/api/funds').expect(200);
  assert.deepEqual(
    pub.body.items.map((fund) => fund.name),
    ['General Fund', 'Zakat'],
  );
  assert.equal(pub.body.items[0].id, general.id);

  const admin = await ctx.asFinance.get('/api/admin/funds').expect(200);
  assert.equal(admin.body.total, 3);
  const inactive = await ctx.asFinance.get('/api/admin/funds?active=false').expect(200);
  assert.equal(inactive.body.items[0].id, closed.id);

  const updated = await ctx.asFinance
    .put(`/api/admin/funds/${zakat.id}`)
    .send({ description: 'Zakat eligible' })
    .expect(200);
  assert.equal(updated.body.fund.description, 'Zakat eligible');
  await ctx.asFinance.post('/api/admin/funds').send({}).expect(400);
  await ctx.request.get('/api/admin/funds').expect(401);
});

test('checkout returns 503 when Stripe is not configured', async () => {
  const res = await checkout({
    donor,
    items: [{ fund: general.id, amount: 5000 }],
    frequency: 'one_off',
  }).expect(503);
  assert.equal(typeof res.body.error, 'string');
  assert.equal(await Donation.countDocuments(), 0);

  const hook = await ctx.request
    .post('/api/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .send('{}')
    .expect(503);
  assert.equal(typeof hook.body.error, 'string');
});

test('checkout validates the donor, the amounts and the funds', async (t) => {
  const stripe = stubStripe(t);
  const base = { donor, items: [{ fund: general.id, amount: 5000 }], frequency: 'one_off' };
  const bad = [
    { ...base, donor: { ...donor, email: 'nope' } },
    { ...base, donor: { email: donor.email } },
    { ...base, frequency: 'weekly' },
    { ...base, items: [] },
    { ...base, items: [{ fund: general.id, amount: 50.5 }] },
    { ...base, items: [{ fund: general.id, amount: 50 }] },
    { ...base, items: [{ fund: general.id, amount: -500 }] },
    { ...base, items: [{ fund: 'not-an-id', amount: 5000 }] },
    { ...base, items: [{ fund: closed.id, amount: 5000 }] },
    { ...base, items: [{ fund: '64b000000000000000000000', amount: 5000 }] },
  ];
  for (const body of bad) {
    const res = await checkout(body).expect(400);
    assert.equal(typeof res.body.error, 'string');
  }
  assert.equal(stripe.created.length, 0);
  assert.equal(await Donation.countDocuments(), 0);
});

test('one off gift: checkout, webhook marks it paid, receipt is sent once', async (t) => {
  const stripe = stubStripe(t);
  const res = await checkout({
    donor,
    items: [
      { fund: general.id, amount: 5000 },
      { fund: zakat.id, amount: 2550 },
    ],
    frequency: 'one_off',
  }).expect(200);
  assert.deepEqual(Object.keys(res.body), ['url']);
  const sessionId = sessionIdFrom(res.body.url);

  // What was sent to Stripe: AUD, integer cents, one inline priced line item per fund.
  const params = stripe.created[0];
  assert.equal(params.mode, 'payment');
  assert.equal(params.customer_email, 'fatima@test.local');
  assert.deepEqual(
    params.line_items.map((item) => [
      item.price_data.currency,
      item.price_data.unit_amount,
      item.price_data.product_data.name,
      item.quantity,
      item.price_data.recurring,
    ]),
    [
      ['aud', 5000, 'General Fund', 1, undefined],
      ['aud', 2550, 'Zakat', 1, undefined],
    ],
  );
  assert.equal(
    params.success_url,
    'http://localhost:3000/donate/thank-you?session_id={CHECKOUT_SESSION_ID}',
  );
  assert.ok(params.cancel_url.startsWith('http://localhost:3000/'));

  const pending = await Donation.findOne({ stripeSessionId: sessionId });
  assert.equal(params.metadata.donationId, String(pending._id));
  assert.equal(pending.status, 'pending');
  assert.equal(pending.total, 7550);
  assert.equal(pending.currency, 'aud');
  assert.equal(pending.receiptNumber, '');

  // Before payment the thank you page sees a pending donation.
  const early = await ctx.request.get(`/api/donations/session/${sessionId}`).expect(200);
  assert.equal(early.body.donation.status, 'pending');
  assert.equal(stripe.sent.length, 0);

  // Stripe calls the webhook; a second delivery of the same event changes nothing.
  const session = stripe.pay(sessionId);
  const hook = await stripe.webhook('checkout.session.completed', session).expect(200);
  assert.deepEqual(hook.body, { received: true });
  await stripe.webhook('checkout.session.completed', session).expect(200);

  const paid = await ctx.request.get(`/api/donations/session/${sessionId}`).expect(200);
  assert.deepEqual(Object.keys(paid.body.donation).sort(), [
    'account',
    'currency',
    'email',
    'frequency',
    'items',
    'receiptNumber',
    'status',
    'total',
  ]);
  assert.equal(paid.body.donation.status, 'paid');
  // A guest with no account for this email: the thank you page offers to create one.
  assert.equal(paid.body.donation.account, 'none');
  assert.equal(paid.body.donation.email, 'fatima@test.local');
  assert.equal(paid.body.donation.total, 7550);
  assert.equal(paid.body.donation.currency, 'aud');
  assert.equal(paid.body.donation.frequency, 'one_off');
  assert.match(paid.body.donation.receiptNumber, /^ISRA-\d{8}-[0-9A-F]{6}$/);
  assert.deepEqual(paid.body.donation.items, [
    { fund: general.id, name: 'General Fund', amount: 5000 },
    { fund: zakat.id, name: 'Zakat', amount: 2550 },
  ]);

  const stored = await Donation.findOne({ stripeSessionId: sessionId });
  assert.equal(stored.stripePaymentIntentId, `pi_${sessionId}`);
  assert.equal(stored.stripeCustomerId, 'cus_test_1');
  assert.equal(stored.emailStatus, 'sent');
  assert.equal(stored.livemode, false);

  assert.equal(stripe.sent.length, 1);
  assert.deepEqual(stripe.sent[0].to, ['fatima@test.local']);
  assert.match(stripe.sent[0].subject, new RegExp(stored.receiptNumber));
  assert.match(stripe.sent[0].html, /75\.50 AUD/);
});

test('a gift keeps the country and the in memory name, and the receipt and CSV show them', async (t) => {
  const stripe = stubStripe(t);
  const res = await checkout({
    donor: { ...donor, country: 'Australia' },
    inMemoryOf: 'Aminah Rahman',
    items: [{ fund: general.id, amount: 5000 }],
    frequency: 'one_off',
  }).expect(200);
  const sessionId = sessionIdFrom(res.body.url);
  const pending = await Donation.findOne({ stripeSessionId: sessionId });
  assert.equal(pending.donor.country, 'Australia');
  assert.equal(pending.inMemoryOf, 'Aminah Rahman');

  await stripe.webhook('checkout.session.completed', stripe.pay(sessionId)).expect(200);
  assert.match(stripe.sent.at(-1).html, /In memory of/);
  assert.match(stripe.sent.at(-1).html, /Aminah Rahman/);

  const csv = await ctx.asFinance.get('/api/admin/donations/export').expect(200);
  assert.match(csv.text, /Country,In memory of/);
  assert.match(csv.text, /Australia,Aminah Rahman/);

  // Both are optional, and an over long name is refused.
  await checkout({
    donor,
    inMemoryOf: 'x'.repeat(121),
    items: [{ fund: general.id, amount: 5000 }],
    frequency: 'one_off',
  }).expect(400);
  // The counts in the later tests do not include this gift.
  await Donation.deleteOne({ stripeSessionId: sessionId });
});

test('one off gift: the thank you page records the payment when the webhook is late', async (t) => {
  const stripe = stubStripe(t);
  const res = await checkout({
    donor,
    items: [{ fund: general.id, amount: 10000 }],
    frequency: 'one_off',
    returnPath: '/support/give',
  }).expect(200);
  const sessionId = sessionIdFrom(res.body.url);
  assert.equal(stripe.created[0].cancel_url, 'http://localhost:3000/support/give');

  const session = stripe.pay(sessionId);
  const first = await ctx.request.get(`/api/donations/session/${sessionId}`).expect(200);
  assert.equal(first.body.donation.status, 'paid');
  const receipt = first.body.donation.receiptNumber;
  assert.ok(receipt);

  // The webhook arrives afterwards, and the page is refreshed: still one receipt, same number.
  await stripe.webhook('checkout.session.completed', session).expect(200);
  const again = await ctx.request.get(`/api/donations/session/${sessionId}`).expect(200);
  assert.equal(again.body.donation.receiptNumber, receipt);
  assert.equal(stripe.sent.length, 1);
  // Once paid, Stripe is not asked again.
  assert.equal(stripe.state.retrieved, 1);

  await ctx.request.get('/api/donations/session/cs_test_unknown').expect(404);
});

test('monthly gift: subscription checkout, renewals and cancellation', async (t) => {
  const stripe = stubStripe(t);
  const res = await checkout({
    donor: { name: 'Omar Monthly', email: 'omar@test.local' },
    items: [{ fund: zakat.id, amount: 3000 }],
    frequency: 'monthly',
  }).expect(200);
  const sessionId = sessionIdFrom(res.body.url);
  const params = stripe.created[0];
  assert.equal(params.mode, 'subscription');
  assert.deepEqual(params.line_items[0].price_data.recurring, { interval: 'month' });
  assert.equal(params.line_items[0].price_data.unit_amount, 3000);

  const session = stripe.pay(sessionId);
  await stripe.webhook('checkout.session.completed', session).expect(200);
  let donation = await Donation.findOne({ stripeSessionId: sessionId });
  assert.equal(donation.status, 'paid');
  assert.equal(donation.frequency, 'monthly');
  assert.equal(donation.stripeSubscriptionId, session.subscription);
  assert.equal(donation.donor.phone, '');

  // The first invoice belongs to the checkout itself; later invoices are renewals, once each.
  const invoice = (id, reason) => ({
    id,
    subscription: session.subscription,
    billing_reason: reason,
    amount_paid: 3000,
  });
  await stripe.webhook('invoice.paid', invoice('in_1', 'subscription_create')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_2', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_2', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_3', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.payment_failed', invoice('in_4', 'subscription_cycle')).expect(200);
  donation = await Donation.findOne({ stripeSessionId: sessionId });
  assert.deepEqual(
    donation.renewals.map((renewal) => [renewal.stripeInvoiceId, renewal.amount]),
    [
      ['in_2', 3000],
      ['in_3', 3000],
    ],
  );
  assert.equal(donation.status, 'paid');
  // First receipt plus one per renewal.
  assert.equal(stripe.sent.length, 3);

  await stripe.webhook('customer.subscription.deleted', { id: session.subscription }).expect(200);
  donation = await Donation.findOne({ stripeSessionId: sessionId });
  // The monthly gift ends; the payments it made stay paid and keep counting.
  assert.equal(donation.status, 'paid');
  assert.equal(donation.subscriptionStatus, 'cancelled');
  assert.equal(donation.cancelledBy.by, 'stripe');
});

test('an unpaid or expired session is never recorded as paid; refunds are tracked', async (t) => {
  const stripe = stubStripe(t);
  const res = await checkout({
    donor,
    items: [{ fund: general.id, amount: 2000 }],
    frequency: 'one_off',
  }).expect(200);
  const sessionId = sessionIdFrom(res.body.url);
  const session = stripe.state.sessions.get(sessionId);

  // Declined card: the session completes nothing and the page still shows pending.
  await stripe.webhook('checkout.session.completed', session).expect(200);
  const pending = await ctx.request.get(`/api/donations/session/${sessionId}`).expect(200);
  assert.equal(pending.body.donation.status, 'pending');
  assert.equal(pending.body.donation.receiptNumber, '');

  await stripe.webhook('checkout.session.expired', session).expect(200);
  const failed = await Donation.findOne({ stripeSessionId: sessionId });
  assert.equal(failed.status, 'failed');
  assert.equal(stripe.sent.length, 0);

  // Refund of the first paid gift (cs_test_1 from the earlier test).
  const paid = await Donation.findOne({ stripeSessionId: 'cs_test_1' });
  await stripe
    .webhook('charge.refunded', { payment_intent: paid.stripePaymentIntentId, refunded: true })
    .expect(200);
  const refunded = await Donation.findById(paid._id);
  assert.equal(refunded.status, 'refunded');
});

test('webhook rejects a bad signature and a missing one', async (t) => {
  const stripe = stubStripe(t);
  const count = await Donation.countDocuments({ status: 'paid' });
  const forged = { id: 'cs_test_forged', payment_status: 'paid' };

  const wrong = await stripe
    .webhook('checkout.session.completed', forged, { secret: 'whsec_wrong' })
    .expect(400);
  assert.match(wrong.body.error, /signature/i);

  await ctx.request
    .post('/api/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ type: 'checkout.session.completed', data: { object: forged } }))
    .expect(400);
  assert.equal(await Donation.countDocuments({ status: 'paid' }), count);
});

test('a Stripe failure during checkout leaves no donation behind', async (t) => {
  const stripe = stubStripe(t);
  const client = new Stripe('sk_test_stubbed');
  client.checkout.sessions.create = async () => {
    throw new Error('Stripe is down');
  };
  setStripeClient(client);
  t.mock.method(console, 'error', () => {});
  const count = await Donation.countDocuments();

  const res = await checkout({
    donor,
    items: [{ fund: general.id, amount: 2000 }],
    frequency: 'one_off',
  }).expect(502);
  assert.equal(typeof res.body.error, 'string');
  assert.equal(await Donation.countDocuments(), count);
  assert.equal(stripe.sent.length, 0);
});

test('admin donations: list with testMode, filters and CSV export', async (t) => {
  const list = await ctx.asFinance.get('/api/admin/donations').expect(200);
  assert.equal(list.body.total, 4);
  assert.equal(list.body.page, 1);
  assert.equal(list.body.pages, 1);
  assert.equal(list.body.testMode, true);
  assert.equal(list.body.items[0].donor.email, 'fatima@test.local');
  assert.equal(typeof list.body.items[0].id, 'string');

  const paid = await ctx.asFinance.get('/api/admin/donations?status=paid').expect(200);
  assert.equal(paid.body.total, 2);
  const monthly = await ctx.asFinance.get('/api/admin/donations?frequency=monthly').expect(200);
  assert.equal(monthly.body.total, 1);
  assert.equal(monthly.body.items[0].status, 'paid');
  assert.equal(monthly.body.items[0].subscriptionStatus, 'cancelled');
  const search = await ctx.asFinance.get('/api/admin/donations?search=omar').expect(200);
  assert.equal(search.body.total, 1);

  const today = new Date().toISOString().slice(0, 10);
  const inRange = await ctx.asFinance
    .get(`/api/admin/donations?from=${today}&to=${today}`)
    .expect(200);
  assert.equal(inRange.body.total, 4);
  const future = await ctx.asFinance.get('/api/admin/donations?from=2999-01-01').expect(200);
  assert.equal(future.body.total, 0);
  await ctx.asFinance.get('/api/admin/donations?from=yesterday').expect(400);

  const one = await ctx.asFinance.get(`/api/admin/donations/${list.body.items[0].id}`).expect(200);
  assert.equal(one.body.donation.id, list.body.items[0].id);

  const csv = await ctx.asFinance.get('/api/admin/donations/export?status=refunded').expect(200);
  assert.match(csv.headers['content-type'], /^text\/csv/);
  const lines = csv.text.trim().split('\r\n');
  assert.equal(
    lines[0],
    'Date,Receipt,Name,Email,Phone,Country,In memory of,Funds,Total,Currency,Frequency,Status,Renewals,Receipt email,Mode,Stripe session',
  );
  assert.equal(lines.length, 2);
  assert.match(
    lines[1],
    /,Fatima Noor,fatima@test\.local,0400 000 000,,,General Fund 50\.00; Zakat 25\.50,75\.50,AUD,one_off,refunded,0,sent,test,cs_test_1$/,
  );

  // A live key switches the badge off.
  process.env.STRIPE_SECRET_KEY = 'sk_live_not_real';
  t.after(() => delete process.env.STRIPE_SECRET_KEY);
  const live = await ctx.asFinance.get('/api/admin/donations').expect(200);
  assert.equal(live.body.testMode, false);

  await ctx.request.get('/api/admin/donations').expect(401);
  await ctx.request.get('/api/admin/donations/export').expect(401);
});

// A pending gift as checkout leaves it, without going through the checkout rate limit.
async function pendingGift(stripe, frequency, amount) {
  sessionCount += 1;
  const id = `cs_test_${sessionCount}`;
  const mode = frequency === 'monthly' ? 'subscription' : 'payment';
  stripe.state.sessions.set(id, {
    id,
    livemode: false,
    mode,
    payment_status: 'unpaid',
    payment_intent: null,
    subscription: null,
    customer: null,
    metadata: {},
  });
  await Donation.create({
    donor: { name: donor.name, email: donor.email },
    items: [{ fund: general.id, name: 'General Fund', amount }],
    total: amount,
    frequency,
    stripeSessionId: id,
  });
  return id;
}

test('Calcite Watch: payment results are reported once each, with no donor details', async (t) => {
  const stripe = stubStripe(t);
  process.env.CALCITE_WATCH_TOKEN = 'test-watch-token';
  t.after(() => delete process.env.CALCITE_WATCH_TOKEN);
  const calls = stubFetch(t);
  const events = () =>
    calls
      .filter((call) => call.url.endsWith('/event'))
      .map((call) => {
        assert.equal(call.options.headers.authorization, 'Bearer test-watch-token');
        return JSON.parse(call.options.body);
      });

  // One off gift: the webhook and the thank you page both see it paid; one payment_ok.
  const oneOffSession = stripe.pay(await pendingGift(stripe, 'one_off', 4000));
  await stripe.webhook('checkout.session.completed', oneOffSession).expect(200);
  await stripe.webhook('checkout.session.completed', oneOffSession).expect(200);
  await ctx.request.get(`/api/donations/session/${oneOffSession.id}`).expect(200);

  // Monthly gift: the first payment counts through checkout, not through its first invoice.
  const monthlySession = stripe.pay(await pendingGift(stripe, 'monthly', 1500));
  await stripe.webhook('checkout.session.completed', monthlySession).expect(200);
  const invoice = (id, reason) => ({
    id,
    subscription: monthlySession.subscription,
    billing_reason: reason,
    amount_paid: 1500,
  });
  await stripe.webhook('invoice.paid', invoice('in_w1', 'subscription_create')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_w2', 'subscription_cycle')).expect(200);
  await stripe.webhook('invoice.paid', invoice('in_w2', 'subscription_cycle')).expect(200);
  await stripe
    .webhook('invoice.payment_failed', invoice('in_w3', 'subscription_cycle'))
    .expect(200);

  // An expired checkout is abandoned, not failed; a delayed payment that fails is.
  const expiredSession = stripe.state.sessions.get(await pendingGift(stripe, 'one_off', 1000));
  await stripe.webhook('checkout.session.expired', expiredSession).expect(200);
  await stripe.webhook('checkout.session.async_payment_failed', expiredSession).expect(200);

  // A forged event is not reported; a verified one that fails to process is.
  await stripe
    .webhook('checkout.session.completed', oneOffSession, { secret: 'whsec_wrong' })
    .expect(400);
  t.mock.method(console, 'error', () => {});
  t.mock.method(Donation, 'findOne', () => {
    throw new Error('database down');
  });
  await stripe.webhook('checkout.session.completed', oneOffSession).expect(500);
  Donation.findOne.mock.restore();

  const sent = events();
  assert.deepEqual(sent, [
    { project: 'isra', type: 'payment_ok', provider: 'stripe' },
    { project: 'isra', type: 'payment_ok', provider: 'stripe' },
    { project: 'isra', type: 'payment_ok', provider: 'stripe' },
    {
      project: 'isra',
      type: 'payment_failed',
      provider: 'stripe',
      reason: 'invoice.payment_failed',
    },
    {
      project: 'isra',
      type: 'payment_failed',
      provider: 'stripe',
      reason: 'checkout.session.async_payment_failed',
    },
    {
      project: 'isra',
      type: 'webhook_failed',
      provider: 'stripe',
      reason: 'checkout.session.completed',
    },
  ]);
  const raw = calls.map((call) => call.options.body).join(' ');
  for (const secret of [donor.name, donor.email.toLowerCase(), '4000', '1500', 'cus_', 'cs_test']) {
    assert.ok(!raw.toLowerCase().includes(secret.toLowerCase()), `leaked ${secret}`);
  }
});

test('Calcite Watch is off without a token', async (t) => {
  const stripe = stubStripe(t);
  const calls = stubFetch(t);
  const id = await pendingGift(stripe, 'one_off', 1200);
  await stripe.webhook('checkout.session.completed', stripe.pay(id)).expect(200);
  assert.equal(calls.filter((call) => call.url.endsWith('/event')).length, 0);
});
