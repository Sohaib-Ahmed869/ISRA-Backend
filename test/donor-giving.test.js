// Donor portal giving: linking gifts to accounts, the shared totals helper, ownership, and
// receipt and statement PDFs (brief Sections 6.2, 6.3, 6.6 and rules 2, 4 to 7, 9, 11).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('./helpers');
const {
  captureEmail,
  stubStripe,
  makeFund,
  makeDonor,
  makeGift,
  binary,
} = require('./giving-helpers');
const Donation = require('../src/models/Donation');
const Donor = require('../src/models/Donor');
const SiteSettings = require('../src/models/SiteSettings');
const fyUtils = require('../src/utils/financialYear');
const { sumPayments } = require('../src/services/giving');

let ctx;
let general;
let zakat;
before(async () => {
  ctx = await setup();
  general = await makeFund('General Fund');
  zakat = await makeFund('Zakat');
});
after(teardown);

const get = (url, token) => ctx.request.get(url).set('Authorization', `Bearer ${token}`);
const post = (url, token, body = {}) =>
  ctx.request.post(url).set('Authorization', `Bearer ${token}`).send(body);
const pdf = (url, token) => get(url, token).buffer(true).parse(binary);

// Sydney times: AEST is UTC+10 in June and July.
const sydney = (iso) => new Date(`${iso}+10:00`);

test('financial year helpers use Sydney time and 1 July to 30 June', () => {
  assert.equal(fyUtils.fyOf(sydney('2026-06-30T23:59:00')), '2025-26');
  assert.equal(fyUtils.fyOf(sydney('2026-07-01T00:00:00')), '2026-27');
  // The century rolls over: 1 January 2100 in Sydney is in the 2099-00 financial year.
  assert.equal(fyUtils.fyOf(new Date('2099-12-31T20:00:00Z')), '2099-00');
  assert.equal(fyUtils.parseFy('2099-00').fy, '2099-00');
  const fy = fyUtils.parseFy('2025-26');
  assert.equal(fy.start.toISOString(), '2025-06-30T14:00:00.000Z');
  assert.equal(fy.end.toISOString(), '2026-06-30T14:00:00.000Z');
  assert.equal(fyUtils.fyDisplay('2025-26'), '2025 to 26');
  for (const bad of ['2025', '2025-27', '25-26', 'x']) {
    assert.throws(() => fyUtils.parseFy(bad), /2025-26/);
  }
  // Daylight saving: midnight on 1 January in Sydney is UTC+11.
  assert.equal(fyUtils.zonedMidnight(2026, 1, 1).toISOString(), '2025-12-31T13:00:00.000Z');
});

test('verifying links every earlier gift with that email, monthly included, and not before', async (t) => {
  const sent = captureEmail(t);
  const email = 'linked@test.local';
  const oneOff = await makeGift({ email, items: [[general, 5000]] });
  const monthly = await makeGift({
    email,
    items: [[zakat, 2000]],
    frequency: 'monthly',
    renewals: [{ amount: 2000, paidAt: new Date() }],
    stripeCustomerId: 'cus_from_gift',
  });
  const other = await makeGift({ email: 'someone-else@test.local', items: [[general, 900]] });

  await ctx.request
    .post('/api/donor/register')
    .set('X-Forwarded-For', '10.9.0.1')
    .send({ firstName: 'Lina', lastName: 'Ahmed', email, password: 'donor-password-1' })
    .expect(201);
  // Registered but not verified: nothing is linked.
  assert.equal(
    await Donation.countDocuments({ donorAccount: { $ne: null }, 'donor.email': email }),
    0,
  );
  const login = await ctx.request
    .post('/api/donor/login')
    .send({ email, password: 'donor-password-1' })
    .expect(200);
  const before = await get('/api/donor/summary', login.body.token).expect(200);
  assert.equal(before.body.summary.totalGiven, 0);

  const code = sent.at(-1).html.match(/>(\d{6})</)[1];
  const verified = await ctx.request
    .post('/api/donor/verify')
    .set('X-Forwarded-For', '10.9.0.2')
    .send({ email, code })
    .expect(200);
  const token = verified.body.token;

  const donor = await Donor.findOne({ email });
  for (const gift of [oneOff, monthly]) {
    assert.equal(String((await Donation.findById(gift._id)).donorAccount), String(donor._id));
  }
  assert.equal((await Donation.findById(other._id)).donorAccount, null);
  // The Stripe customer is picked up from the linked gifts.
  assert.equal(donor.stripeCustomerId, 'cus_from_gift');

  const summary = await get('/api/donor/summary', token).expect(200);
  assert.equal(summary.body.summary.totalGiven, 9000);
  assert.equal(summary.body.summary.paymentCount, 3);
  assert.equal(summary.body.summary.activeMonthlyGifts, 1);
  const monthlyList = await get('/api/donor/monthly', token).expect(200);
  assert.equal(monthlyList.body.items.length, 1);
  assert.equal(monthlyList.body.items[0].totalPaid, 4000);
});

test('a new paid gift is linked to a verified donor with that email, never an unverified one', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  const { donor } = await makeDonor('verified-payer@test.local');
  await makeDonor('unverified-payer@test.local', { verified: false });

  const pay = async (email) => {
    const res = await ctx.request
      .post('/api/donations/checkout')
      .send({
        donor: { name: 'Guest', email },
        items: [{ fund: String(general._id), amount: 2500 }],
        frequency: 'one_off',
      })
      .expect(200);
    const id = res.body.url.split('/').pop();
    await stripe.webhook('checkout.session.completed', stripe.pay(id)).expect(200);
    return Donation.findOne({ stripeSessionId: id });
  };

  const linked = await pay('verified-payer@test.local');
  assert.equal(String(linked.donorAccount), String(donor._id));
  const notLinked = await pay('unverified-payer@test.local');
  assert.equal(notLinked.donorAccount, null);
});

test('totals come from paid payments only: refunds and unpaid gifts never count', async () => {
  const { donor, token } = await makeDonor('totals@test.local');
  const mine = { donorAccount: donor._id, email: 'totals@test.local' };
  await makeGift({ ...mine, items: [[general, 10000]] });
  await makeGift({ ...mine, items: [[general, 7000]], status: 'refunded' });
  await makeGift({ ...mine, items: [[zakat, 3000]], status: 'pending' });
  await makeGift({ ...mine, items: [[zakat, 3000]], status: 'failed', paidAt: null });
  // A monthly gift that was started but never paid is not active anywhere (rule 4).
  await makeGift({ ...mine, items: [[zakat, 1500]], frequency: 'monthly', status: 'pending' });
  await makeGift({
    ...mine,
    items: [[zakat, 2000]],
    frequency: 'monthly',
    renewals: [
      { amount: 2000, paidAt: new Date() },
      { amount: 2000, paidAt: new Date(), refundedAt: new Date() },
    ],
  });

  const res = await get('/api/donor/summary', token).expect(200);
  const summary = res.body.summary;
  assert.equal(summary.totalGiven, 14000);
  assert.equal(summary.paymentCount, 3);
  assert.equal(summary.givenThisFinancialYear, 14000);
  assert.equal(summary.financialYear, fyUtils.fyOf());
  assert.equal(summary.activeMonthlyGifts, 1);
  assert.ok(summary.lastGiftAt);
  assert.ok(Number.isInteger(summary.totalGiven));
  // Recent gifts show refunded payments marked as such, up to 5.
  assert.equal(summary.recent.length, 5);
  assert.ok(summary.recent.every((row) => ['paid', 'refunded'].includes(row.status)));

  const monthly = await get('/api/donor/monthly', token).expect(200);
  assert.equal(monthly.body.items.length, 1);
  assert.equal(monthly.body.items[0].status, 'active');
  assert.equal(monthly.body.items[0].totalPaid, 4000);
  assert.equal(monthly.body.items[0].payments, 2);

  // The same helper gives the same answer to anyone who asks.
  const helper = await sumPayments({ donorAccount: donor._id });
  assert.equal(helper.total, 14000);
});

test('my donations: renewals are rows of their own, filters by financial year and fund, paged', async () => {
  const { donor, token } = await makeDonor('history@test.local');
  const mine = { donorAccount: donor._id, email: 'history@test.local' };
  await makeGift({ ...mine, items: [[general, 1000]], paidAt: sydney('2025-08-01T10:00:00') });
  await makeGift({ ...mine, items: [[zakat, 2000]], paidAt: sydney('2026-06-30T23:30:00') });
  await makeGift({
    ...mine,
    items: [
      [general, 500],
      [zakat, 500],
    ],
    frequency: 'monthly',
    paidAt: sydney('2026-07-01T00:30:00'),
    renewals: [
      { amount: 1000, paidAt: sydney('2026-08-01T09:00:00') },
      { amount: 1000, paidAt: sydney('2026-09-01T09:00:00') },
    ],
  });

  const all = await get('/api/donor/donations', token).expect(200);
  assert.equal(all.body.total, 5);
  assert.deepEqual(all.body.filters.financialYears, ['2026-27', '2025-26']);
  assert.deepEqual(
    all.body.filters.funds.map((fund) => fund.name),
    ['General Fund', 'Zakat'],
  );
  const first = all.body.items[0];
  assert.equal(first.renewal, true);
  assert.equal(typeof first.invoice, 'string');
  assert.equal(first.frequency, 'monthly');
  assert.equal(first.status, 'paid');
  assert.ok(first.receiptNumber);

  const fy2526 = await get('/api/donor/donations?fy=2025-26', token).expect(200);
  assert.equal(fy2526.body.total, 2);
  const fy2627 = await get('/api/donor/donations?fy=2026-27', token).expect(200);
  assert.equal(fy2627.body.total, 3);
  await get('/api/donor/donations?fy=2026', token).expect(400);

  const zakatOnly = await get(`/api/donor/donations?fund=${zakat._id}`, token).expect(200);
  assert.equal(zakatOnly.body.total, 4);

  const page = await get('/api/donor/donations?limit=2&page=2', token).expect(200);
  assert.equal(page.body.items.length, 2);
  assert.equal(page.body.pages, 3);
  assert.equal(page.body.page, 2);
});

test("a donor only ever reads their own records: 404 for anyone else's (rule 7)", async (t) => {
  stubStripe(t, ctx.request);
  const a = await makeDonor('donor-a@test.local');
  const b = await makeDonor('donor-b@test.local');
  const giftB = await makeGift({
    email: 'donor-b@test.local',
    donorAccount: b.donor._id,
    items: [[general, 4200]],
    paidAt: sydney('2025-09-01T10:00:00'),
  });
  const monthlyB = await makeGift({
    email: 'donor-b@test.local',
    donorAccount: b.donor._id,
    items: [[zakat, 1000]],
    frequency: 'monthly',
    stripeCustomerId: 'cus_b',
    renewals: [{ amount: 1000, paidAt: new Date() }],
  });

  // B can read B's receipt.
  await pdf(`/api/donor/receipts/${giftB._id}`, b.token).expect(200);

  // A cannot: same 404 as a record that does not exist.
  const receipt = await get(`/api/donor/receipts/${giftB._id}`, a.token).expect(404);
  assert.equal(receipt.body.error, 'Receipt not found');
  await get(
    `/api/donor/receipts/${monthlyB._id}?invoice=${monthlyB.renewals[0].stripeInvoiceId}`,
    a.token,
  ).expect(404);
  await get('/api/donor/receipts/not-an-id', a.token).expect(404);
  for (const action of ['pause', 'resume', 'cancel']) {
    await post(`/api/donor/monthly/${monthlyB._id}/${action}`, a.token).expect(404);
  }
  await post('/api/donor/billing-portal', a.token, { donationId: String(monthlyB._id) }).expect(
    404,
  );

  // A's own lists and statements never include B's gifts.
  const list = await get('/api/donor/donations', a.token).expect(200);
  assert.equal(list.body.total, 0);
  const monthly = await get('/api/donor/monthly', a.token).expect(200);
  assert.equal(monthly.body.items.length, 0);
  const summary = await get('/api/donor/summary', a.token).expect(200);
  assert.equal(summary.body.summary.totalGiven, 0);
  // A's statement for the year of B's gift is empty, not B's.
  const statementA = await pdf('/api/donor/statements/2025-26', a.token).expect(200);
  const statementB = await pdf('/api/donor/statements/2025-26', b.token).expect(200);
  assert.ok(statementA.body.length < statementB.body.length);
  assert.equal((await Donation.findById(monthlyB._id)).subscriptionStatus, 'active');
});

test('receipt and statement PDFs download with the right headers; refunded payments have none', async () => {
  const { donor, token } = await makeDonor('pdfs@test.local');
  const mine = { donorAccount: donor._id, email: 'pdfs@test.local' };
  const gift = await makeGift({
    ...mine,
    items: [
      [general, 5000],
      [zakat, 2550],
    ],
  });
  const refunded = await makeGift({ ...mine, items: [[general, 900]], status: 'refunded' });
  const monthly = await makeGift({
    ...mine,
    items: [[zakat, 1000]],
    frequency: 'monthly',
    renewals: [
      { amount: 1000, paidAt: new Date() },
      { amount: 1000, paidAt: new Date(), refundedAt: new Date() },
    ],
  });

  const receipt = await pdf(`/api/donor/receipts/${gift._id}`, token).expect(200);
  assert.equal(receipt.headers['content-type'], 'application/pdf');
  assert.match(
    receipt.headers['content-disposition'],
    /attachment; filename="receipt-ISRA-TEST-\d+\.pdf"/,
  );
  assert.equal(receipt.headers['cache-control'], 'no-store');
  assert.equal(receipt.body.subarray(0, 5).toString(), '%PDF-');

  await pdf(`/api/donor/receipts/${monthly._id}`, token).expect(200);
  await pdf(
    `/api/donor/receipts/${monthly._id}?invoice=${monthly.renewals[0].stripeInvoiceId}`,
    token,
  ).expect(200);
  await get(
    `/api/donor/receipts/${monthly._id}?invoice=${monthly.renewals[1].stripeInvoiceId}`,
    token,
  ).expect(404);
  await get(`/api/donor/receipts/${monthly._id}?invoice=in_nope`, token).expect(404);
  await get(`/api/donor/receipts/${refunded._id}`, token).expect(404);

  const statement = await pdf(`/api/donor/statements/${fyUtils.fyOf()}`, token).expect(200);
  assert.match(
    statement.headers['content-disposition'],
    new RegExp(`isra-statement-${fyUtils.fyOf()}\\.pdf`),
  );
  assert.equal(statement.body.subarray(0, 5).toString(), '%PDF-');
  await get('/api/donor/statements/2025', token).expect(400);

  // The Receipts settings are optional: blank fields are skipped, filled ones are printed.
  await SiteSettings.updateOne(
    { singleton: 'site' },
    {
      $set: {
        receipts: {
          legalName: 'ISRA Academy Ltd',
          abn: '',
          address: '1 Test St\nAuburn NSW',
          taxStatement: 'Test tax line',
        },
      },
    },
    { upsert: true },
  );
  await pdf(`/api/donor/receipts/${gift._id}`, token).expect(200);
});

test('the statement rows are every paid payment in the financial year and nothing else', async () => {
  const { paymentRows } = require('../src/services/giving');
  const { donor } = await makeDonor('statement@test.local');
  const mine = { donorAccount: donor._id, email: 'statement@test.local' };
  await makeGift({ ...mine, items: [[general, 100]], paidAt: sydney('2025-06-30T23:59:00') });
  await makeGift({ ...mine, items: [[general, 200]], paidAt: sydney('2025-07-01T00:00:00') });
  await makeGift({ ...mine, items: [[general, 400]], paidAt: sydney('2026-06-30T23:59:00') });
  await makeGift({ ...mine, items: [[general, 800]], paidAt: sydney('2026-07-01T00:00:00') });
  await makeGift({
    ...mine,
    items: [[general, 1600]],
    status: 'refunded',
    paidAt: sydney('2025-12-01T10:00:00'),
  });
  await makeGift({
    ...mine,
    items: [[zakat, 50]],
    frequency: 'monthly',
    paidAt: sydney('2025-05-01T10:00:00'),
    renewals: [
      { amount: 50, paidAt: sydney('2025-06-01T10:00:00') },
      { amount: 50, paidAt: sydney('2025-07-01T10:00:00') },
      { amount: 50, paidAt: sydney('2025-08-01T10:00:00'), refundedAt: new Date() },
    ],
  });

  const { start, end } = fyUtils.parseFy('2025-26');
  const rows = await paymentRows(
    { donorAccount: donor._id },
    { from: start, to: end },
    { sort: { paidAt: 1 } },
  );
  assert.deepEqual(
    rows.map((row) => row.amount),
    [200, 50, 400],
  );
  assert.ok(rows.every((row) => row.receiptNumber));
});

test('the donor portal migration fixes older monthly gifts and is safe to run twice', async () => {
  const { migrateDonorPortal } = require('../scripts/migrateDonorPortal');
  const running = await makeGift({
    email: 'old@test.local',
    items: [[general, 1000]],
    frequency: 'monthly',
    subscriptionStatus: null,
  });
  const oldCancelled = await makeGift({
    email: 'old@test.local',
    items: [[general, 1000]],
    frequency: 'monthly',
    status: 'cancelled',
    subscriptionStatus: null,
  });
  await Donation.updateOne(
    { _id: running._id },
    { $push: { renewals: { stripeInvoiceId: 'in_old', amount: 1000, paidAt: new Date() } } },
  );
  await Donation.collection.updateOne(
    { _id: running._id, 'renewals.stripeInvoiceId': 'in_old' },
    { $unset: { 'renewals.$.receiptNumber': '' } },
  );

  const first = await migrateDonorPortal();
  assert.ok(first.activated >= 1);
  assert.ok(first.cancelledFixed >= 1);
  assert.ok(first.renewalReceipts >= 1);
  const fixed = await Donation.findById(running._id);
  assert.equal(fixed.subscriptionStatus, 'active');
  assert.match(fixed.renewals.at(-1).receiptNumber, /^ISRA-\d{8}-[0-9A-F]{6}$/);
  const cancelled = await Donation.findById(oldCancelled._id);
  assert.equal(cancelled.status, 'paid');
  assert.equal(cancelled.subscriptionStatus, 'cancelled');

  const second = await migrateDonorPortal();
  assert.deepEqual(second, { activated: 0, cancelledFixed: 0, renewalReceipts: 0 });
});
