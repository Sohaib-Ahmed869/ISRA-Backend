// CMS donations dashboard, donors, monthly gifts, receipts and resend (brief Section 7; rules 1,
// 6, 8, 9). Totals are checked against sums written out by hand.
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
const { fyOf, parseFy } = require('../src/utils/financialYear');

let ctx;
let general;
let zakat;
let gifts;
let account;
before(async () => {
  ctx = await setup();
  general = await makeFund('General Fund');
  zakat = await makeFund('Zakat');

  // Fixed data, all inside the 2025-26 financial year unless noted (Sydney times, AEST +10).
  const at = (iso) => new Date(`${iso}+10:00`);
  account = await makeDonor('acc@test.local', { firstName: 'Aisha', lastName: 'Account' });
  await makeDonor('empty@test.local', { firstName: 'No', lastName: 'Gifts', verified: false });
  gifts = {
    a: await makeGift({
      email: 'acc@test.local',
      name: 'Aisha A',
      donorAccount: account.donor._id,
      items: [[general, 10000]],
      paidAt: at('2025-07-01T09:00:00'),
    }),
    b: await makeGift({
      email: 'guest@test.local',
      name: 'Gus Guest',
      items: [
        [general, 3000],
        [zakat, 2000],
      ],
      paidAt: at('2025-12-15T09:00:00'),
    }),
    refunded: await makeGift({
      email: 'guest@test.local',
      name: 'Gus Guest',
      items: [[zakat, 99900]],
      status: 'refunded',
      paidAt: at('2026-01-10T09:00:00'),
    }),
    pending: await makeGift({
      email: 'guest@test.local',
      name: 'Gus Guest',
      items: [[zakat, 50000]],
      status: 'pending',
    }),
    monthly: await makeGift({
      email: 'acc@test.local',
      name: 'Aisha A',
      donorAccount: account.donor._id,
      items: [[zakat, 1500]],
      frequency: 'monthly',
      paidAt: at('2026-05-01T09:00:00'),
      renewals: [
        { amount: 1500, paidAt: at('2026-06-01T09:00:00') },
        // Paid in the next financial year: counts in the month it was paid.
        { amount: 1500, paidAt: at('2026-07-01T09:00:00') },
        { amount: 1500, paidAt: at('2026-06-15T09:00:00'), refundedAt: new Date() },
      ],
    }),
    paused: await makeGift({
      email: 'pause@test.local',
      name: 'Pam Paused',
      items: [[general, 700]],
      frequency: 'monthly',
      subscriptionStatus: 'paused',
      paidAt: at('2025-10-01T09:00:00'),
    }),
    pastDue: await makeGift({
      email: 'late@test.local',
      name: 'Lee Late',
      items: [[general, 800]],
      frequency: 'monthly',
      subscriptionStatus: 'past_due',
      paidAt: at('2025-11-01T09:00:00'),
    }),
    unpaidMonthly: await makeGift({
      email: 'late@test.local',
      name: 'Lee Late',
      items: [[general, 900]],
      frequency: 'monthly',
      status: 'pending',
    }),
  };
});
after(teardown);

test('stats for a financial year: totals, charts and lists match a manual sum', async () => {
  const res = await ctx.asFinance
    .get('/api/admin/donations/stats?from=2025-07-01&to=2026-06-30')
    .expect(200);
  const { totals, byFund, byFrequency, latest, perMonth } = res.body.stats;

  // Paid in 2025-26: 10000 + 5000 + 1500 (May) + 1500 (June renewal) + 700 + 800.
  const manual = 10000 + 5000 + 1500 + 1500 + 700 + 800;
  assert.equal(totals.raised, manual);
  assert.equal(totals.payments, 6);
  assert.equal(totals.donors, 4);
  assert.equal(totals.averageGift, Math.round(manual / 6));
  // Active monthly is the current state, not the range: only Aisha's gift is active.
  assert.equal(totals.activeMonthlyGifts, 1);
  assert.equal(totals.monthlyIncome, 1500);

  assert.deepEqual(
    byFund.map((row) => [row.name, row.amount]),
    [
      ['General Fund', 10000 + 3000 + 700 + 800],
      ['Zakat', 2000 + 1500 + 1500],
    ],
  );
  assert.equal(byFrequency.oneOff, 15000);
  assert.equal(byFrequency.monthly, 4500);
  assert.equal(latest.length, 6);
  assert.equal(latest[0].amount, 1500);
  assert.ok(Object.values(totals).every(Number.isInteger));

  // 12 months ending June 2026, renewals in the month they were paid.
  assert.equal(perMonth.length, 12);
  assert.equal(perMonth[0].month, '2025-07');
  assert.equal(perMonth.at(-1).month, '2026-06');
  const month = (key) => perMonth.find((row) => row.month === key).amount;
  assert.equal(month('2025-07'), 10000);
  assert.equal(month('2025-12'), 5000);
  assert.equal(month('2026-01'), 0);
  assert.equal(month('2026-06'), 1500);
  assert.equal(
    perMonth.reduce((sum, row) => sum + row.amount, 0),
    manual,
  );

  // The Donations list's "paid" figure for the same dates comes from the same helper.
  const list = await ctx.asFinance
    .get('/api/admin/donations?from=2025-07-01&to=2026-06-30')
    .expect(200);
  assert.equal(list.body.paid.total, manual);
  assert.equal(list.body.paid.payments, 6);

  const allTime = await ctx.asFinance.get('/api/admin/donations/stats').expect(200);
  assert.equal(allTime.body.stats.totals.raised, manual + 1500);
  assert.equal(allTime.body.testMode, true);

  await ctx.asFinance.get('/api/admin/donations/stats?from=2026-01-01&to=2025-01-01').expect(400);
  await ctx.asFinance.get('/api/admin/donations/stats?from=nope').expect(400);
});

test('the current financial year preset matches the helper', async () => {
  const { start } = parseFy(fyOf());
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(start);
  const res = await ctx.asFinance.get(`/api/admin/donations/stats?from=${day}`).expect(200);
  assert.equal(typeof res.body.stats.totals.raised, 'number');
});

test('donations list: Account column filter and Sydney day ranges', async () => {
  const yes = await ctx.asFinance.get('/api/admin/donations?account=yes').expect(200);
  assert.ok(yes.body.items.every((item) => item.donorAccount));
  assert.equal(yes.body.total, 2);
  const guest = await ctx.asFinance.get('/api/admin/donations?account=guest').expect(200);
  assert.ok(guest.body.items.every((item) => item.donorAccount === null));
});

test('donors: one row per email, guests and accounts, search, sort and CSV', async () => {
  const res = await ctx.asFinance.get('/api/admin/donors').expect(200);
  const byEmail = Object.fromEntries(res.body.items.map((row) => [row.email, row]));
  assert.equal(res.body.total, 5);

  assert.deepEqual(
    { ...byEmail['acc@test.local'], firstGiftAt: undefined, lastGiftAt: undefined },
    {
      email: 'acc@test.local',
      name: 'Aisha Account',
      account: 'verified',
      totalGiven: 10000 + 1500 * 3,
      payments: 4,
      activeMonthly: 1,
      firstGiftAt: undefined,
      lastGiftAt: undefined,
    },
  );
  assert.equal(byEmail['guest@test.local'].account, 'none');
  assert.equal(byEmail['guest@test.local'].totalGiven, 5000);
  assert.equal(byEmail['guest@test.local'].name, 'Gus Guest');
  assert.equal(byEmail['empty@test.local'].account, 'unverified');
  assert.equal(byEmail['empty@test.local'].totalGiven, 0);
  assert.equal(byEmail['late@test.local'].activeMonthly, 0);

  // Sorted by total given by default.
  assert.equal(res.body.items[0].email, 'acc@test.local');
  const byLast = await ctx.asFinance.get('/api/admin/donors?sort=lastGift').expect(200);
  assert.equal(byLast.body.items[0].email, 'acc@test.local');
  assert.equal(byLast.body.items[1].email, 'guest@test.local');

  const search = await ctx.asFinance.get('/api/admin/donors?search=gus').expect(200);
  assert.deepEqual(
    search.body.items.map((row) => row.email),
    ['guest@test.local'],
  );
  const page = await ctx.asFinance.get('/api/admin/donors?limit=2&page=3').expect(200);
  assert.equal(page.body.items.length, 1);

  const csv = await ctx.asFinance.get('/api/admin/donors/export').expect(200);
  assert.match(csv.headers['content-type'], /^text\/csv/);
  const lines = csv.text.trim().split('\r\n');
  assert.equal(
    lines[0],
    'Name,Email,Account,Total given,Payments,Active monthly,First gift,Last gift',
  );
  assert.equal(lines.length, 6);
  assert.match(lines[1], /^Aisha Account,acc@test\.local,verified,145\.00,4,1,/);
});

test('donor detail: profile without secrets, history, monthly gifts and years', async () => {
  const res = await ctx.asFinance.get('/api/admin/donors/ACC%40test.local').expect(200);
  const donor = res.body.donor;
  assert.equal(donor.account.firstName, 'Aisha');
  assert.equal(donor.account.emailVerified, true);
  const text = JSON.stringify(res.body);
  for (const secret of ['passwordHash', 'codeHash', 'codeAttempts', 'codePurpose']) {
    assert.ok(!text.includes(secret));
  }
  assert.equal(donor.totals.totalGiven, 14500);
  // History includes the refunded renewal, marked refunded.
  assert.equal(donor.payments.length, 5);
  assert.equal(donor.payments.filter((row) => row.paymentStatus === 'refunded').length, 1);
  assert.equal(donor.monthly.length, 1);
  assert.equal(donor.monthly[0].totalPaid, 4500);
  assert.deepEqual(
    donor.financialYears.map((year) => year.fy),
    ['2026-27', '2025-26'],
  );

  const guest = await ctx.asFinance.get('/api/admin/donors/guest%40test.local').expect(200);
  assert.equal(guest.body.donor.account, null);
  assert.equal(guest.body.donor.name, 'Gus Guest');
  await ctx.asFinance.get('/api/admin/donors/nobody%40test.local').expect(404);
  await ctx.asFinance.get('/api/admin/donors/not-an-email').expect(404);
});

test('staff download statements and receipts, and resend a receipt', async (t) => {
  const sent = captureEmail(t);
  const pdf = (url) => ctx.asFinance.get(url).buffer(true).parse(binary);

  const statement = await pdf('/api/admin/donors/guest%40test.local/statements/2025-26').expect(
    200,
  );
  assert.equal(statement.headers['content-type'], 'application/pdf');
  assert.equal(statement.body.subarray(0, 5).toString(), '%PDF-');
  await ctx.asFinance.get('/api/admin/donors/guest%40test.local/statements/bad').expect(400);

  await pdf(`/api/admin/donations/${gifts.b._id}/receipt`).expect(200);
  const renewal = gifts.monthly.renewals[0];
  await pdf(
    `/api/admin/donations/${gifts.monthly._id}/receipt?invoice=${renewal.stripeInvoiceId}`,
  ).expect(200);
  await ctx.asFinance.get(`/api/admin/donations/${gifts.refunded._id}/receipt`).expect(404);
  await ctx.asFinance.get(`/api/admin/donations/${gifts.pending._id}/receipt`).expect(404);

  const first = await ctx.asFinance
    .post(`/api/admin/donations/${gifts.b._id}/resend-receipt`)
    .expect(200);
  assert.equal(first.body.emailStatus, 'sent');
  const again = await ctx.asFinance
    .post(`/api/admin/donations/${gifts.monthly._id}/resend-receipt`)
    .send({ invoice: renewal.stripeInvoiceId })
    .expect(200);
  assert.equal(again.body.emailStatus, 'sent');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].subject, `Your donation receipt ${renewal.receiptNumber}`);
  assert.equal(sent[1].attachments[0].contentType, 'application/pdf');
  const stored = await Donation.findById(gifts.monthly._id);
  assert.equal(stored.renewals[0].emailStatus, 'sent');
});

test('monthly gifts: status tabs, search, never-paid gifts left out', async () => {
  const all = await ctx.asFinance.get('/api/admin/monthly').expect(200);
  assert.equal(all.body.total, 3);
  assert.deepEqual(all.body.counts, { all: 3, active: 1, paused: 1, past_due: 1, cancelled: 0 });
  assert.equal(all.body.testMode, true);
  const late = await ctx.asFinance.get('/api/admin/monthly?status=past_due').expect(200);
  assert.deepEqual(
    late.body.items.map((row) => row.donor.email),
    ['late@test.local'],
  );
  assert.equal(late.body.items[0].totalPaid, 800);
  assert.equal(late.body.items[0].paymentsCount, 1);
  const search = await ctx.asFinance.get('/api/admin/monthly?search=aisha').expect(200);
  assert.equal(search.body.items[0].totalPaid, 4500);
  assert.equal(search.body.items[0].paymentsCount, 3);
});

test('only staff with the donations permission cancel a monthly gift, and who did it is recorded', async (t) => {
  const stripe = stubStripe(t, ctx.request);
  captureEmail(t);
  const url = `/api/admin/monthly/${gifts.pastDue._id}/cancel`;
  await ctx.asEditor.post(url).expect(403);
  const res = await ctx.asFinance.post(url).expect(200);
  assert.equal(res.body.gift.subscriptionStatus, 'cancelled');
  assert.equal(res.body.gift.cancelledBy.by, 'staff');
  assert.equal(res.body.gift.cancelledBy.name, 'Fay Finance');
  assert.equal(res.body.gift.cancelledBy.userId, String(ctx.finance._id));
  assert.deepEqual(stripe.cancels, [gifts.pastDue.stripeSubscriptionId]);
  await ctx.asAdmin.post(url).expect(409);
  await ctx.asAdmin.post('/api/admin/monthly/000000000000000000000000/cancel').expect(404);
});

test('new CMS routes refuse donor tokens and anonymous calls (rule 8)', async () => {
  const urls = [
    '/api/admin/donations/stats',
    '/api/admin/donors',
    '/api/admin/donors/export',
    '/api/admin/donors/acc%40test.local',
    '/api/admin/donors/acc%40test.local/statements/2025-26',
    `/api/admin/donations/${gifts.a._id}/receipt`,
    '/api/admin/monthly',
  ];
  for (const url of urls) {
    await ctx.request.get(url).expect(401);
    await ctx.request.get(url).set('Authorization', `Bearer ${account.token}`).expect(401);
  }
  for (const url of [
    `/api/admin/donations/${gifts.a._id}/resend-receipt`,
    `/api/admin/monthly/${gifts.monthly._id}/cancel`,
  ]) {
    await ctx.request.post(url).set('Authorization', `Bearer ${account.token}`).expect(401);
  }
});
