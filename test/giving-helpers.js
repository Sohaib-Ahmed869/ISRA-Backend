// Shared helpers for the donor portal and CMS donations tests. Nothing reaches Stripe or Gmail.
const bcrypt = require('bcryptjs');
const Stripe = require('stripe');
const { setStripeClient } = require('../src/config/stripe');
const { setTransport } = require('../src/config/email');
const { signDonorToken } = require('../src/middleware/auth');
const Donor = require('../src/models/Donor');
const Donation = require('../src/models/Donation');
const Fund = require('../src/models/Fund');

const WEBHOOK_SECRET = 'whsec_test_only';
const PASSWORD = 'donor-password-1';
let counter = 0;
const next = () => {
  counter += 1;
  return counter;
};

// Fake SMTP: records every email (with attachments) instead of sending it.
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

// A real Stripe client (so webhook signatures are really checked) with every network call it
// needs replaced by an in-memory fake.
function stubStripe(t, request) {
  const stripe = new Stripe('sk_test_stubbed');
  const state = {
    created: [],
    sessions: new Map(),
    subscriptions: new Map(),
    customers: [],
    portals: [],
    updates: [],
    cancels: [],
  };

  stripe.checkout.sessions.create = async (params) => {
    const id = `cs_test_g${next()}`;
    const session = {
      id,
      url: `https://checkout.stripe.test/pay/${id}`,
      livemode: false,
      mode: params.mode,
      payment_status: 'unpaid',
      payment_intent: null,
      subscription: null,
      customer: params.customer || null,
      metadata: params.metadata,
    };
    state.created.push(params);
    state.sessions.set(id, session);
    return session;
  };
  stripe.checkout.sessions.retrieve = async (id) => state.sessions.get(id);
  stripe.customers.create = async (params) => {
    const customer = { id: `cus_test_${next()}`, ...params };
    state.customers.push(customer);
    return customer;
  };
  const periodEnd = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
  stripe.subscriptions.retrieve = async (id) =>
    state.subscriptions.get(id) || { id, status: 'active', current_period_end: periodEnd };
  stripe.subscriptions.update = async (id, params) => {
    state.updates.push([id, params]);
    const current = state.subscriptions.get(id) || { id, status: 'active' };
    const updated = {
      ...current,
      current_period_end: periodEnd,
      pause_collection: params.pause_collection === '' ? null : params.pause_collection,
    };
    state.subscriptions.set(id, updated);
    return updated;
  };
  stripe.subscriptions.cancel = async (id) => {
    state.cancels.push(id);
    const cancelled = { id, status: 'canceled', pause_collection: null };
    state.subscriptions.set(id, cancelled);
    return cancelled;
  };
  stripe.invoices.retrieve = async (id) => ({ id, payments: { data: [] } });
  stripe.billingPortal.sessions.create = async (params) => {
    state.portals.push(params);
    return { url: `https://billing.stripe.test/session/${next()}` };
  };

  // The donor pays on Stripe's hosted page.
  state.pay = (id) => {
    const session = state.sessions.get(id);
    session.payment_status = 'paid';
    session.customer = session.customer || `cus_guest_${next()}`;
    if (session.mode === 'subscription') session.subscription = `sub_${id}`;
    else session.payment_intent = `pi_${id}`;
    return session;
  };

  state.webhook = (type, object) => {
    const payload = JSON.stringify({ id: `evt_${next()}`, type, data: { object } });
    return request
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set(
        'stripe-signature',
        stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
      )
      .send(payload);
  };

  process.env.STRIPE_SECRET_KEY = 'sk_test_stubbed';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  setStripeClient(stripe);
  t.after(() => {
    setStripeClient(null);
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
  });
  return state;
}

async function makeFund(name) {
  return Fund.create({ name, slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${next()}` });
}

async function makeDonor(email, { verified = true, firstName = 'Test', lastName = 'Donor' } = {}) {
  const donor = await Donor.create({
    firstName,
    lastName,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    emailVerifiedAt: verified ? new Date() : null,
  });
  return { donor, token: signDonorToken(donor) };
}

// A gift straight in the database. items: [[fund, cents], ...]. renewals: [{ amount, paidAt,
// refundedAt? }]. Unpaid gifts have paidAt null.
async function makeGift({
  email,
  name = 'Test Donor',
  items,
  frequency = 'one_off',
  status = 'paid',
  paidAt = new Date(),
  renewals = [],
  donorAccount = null,
  subscriptionStatus,
  stripeCustomerId = '',
}) {
  const n = next();
  const lines = items.map(([fund, amount]) => ({ fund: fund._id, name: fund.name, amount }));
  const total = lines.reduce((sum, line) => sum + line.amount, 0);
  const monthly = frequency === 'monthly';
  return Donation.create({
    donor: { name, email },
    items: lines,
    total,
    frequency,
    status,
    paidAt: status === 'pending' ? null : paidAt,
    receiptNumber: status === 'pending' ? '' : `ISRA-TEST-${String(n).padStart(6, '0')}`,
    emailStatus: 'sent',
    stripeSessionId: `cs_seed_${n}`,
    stripePaymentIntentId: monthly ? '' : `pi_seed_${n}`,
    stripeSubscriptionId: monthly ? `sub_seed_${n}` : '',
    stripeCustomerId,
    donorAccount,
    subscriptionStatus:
      subscriptionStatus !== undefined
        ? subscriptionStatus
        : monthly && status !== 'pending'
          ? 'active'
          : null,
    renewals: renewals.map((renewal, index) => ({
      stripeInvoiceId: `in_seed_${n}_${index}`,
      receiptNumber: `ISRA-RENEW-${n}-${index}`,
      emailStatus: 'sent',
      stripePaymentIntentId: `pi_renew_${n}_${index}`,
      refundedAt: null,
      ...renewal,
    })),
  });
}

// Reads a binary response (a PDF) as a Buffer with supertest.
function binary(res, callback) {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

module.exports = {
  PASSWORD,
  captureEmail,
  stubStripe,
  makeFund,
  makeDonor,
  makeGift,
  binary,
};
