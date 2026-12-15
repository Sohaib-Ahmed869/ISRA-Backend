const { Router } = require('express');
const mongoose = require('mongoose');
const Donation = require('../models/Donation');
const Fund = require('../models/Fund');
const Donor = require('../models/Donor');
const { getStripe, isTestMode } = require('../config/stripe');
const { requirePermission, allow, optionalDonor } = require('../middleware/auth');
const { validate, validateIdParam, objectId, z } = require('../middleware/validate');
const { donationCheckoutLimiter } = require('../middleware/rateLimit');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { sendCsv } = require('../utils/csv');
const { createError } = require('../utils/httpError');
const { recordPaidSession } = require('../services/donations');
const { dashboardStats, paymentRows, sumPayments } = require('../services/giving');
const { receiptPdf, receiptFilename, sendPdf } = require('../services/receiptPdf');
const { sendDonationReceipt } = require('../services/mailer');
const { zonedMidnight } = require('../utils/financialYear');
const {
  CURRENCY,
  DONATION_FREQUENCIES,
  DONATION_STATUSES,
  DONATION_MIN_CENTS,
  DONATION_MAX_CENTS,
  DONATE_SUCCESS_PATH,
  DONATE_CANCEL_PATH,
  LOCAL_FRONTEND_URL,
  ADMIN_PAGE_SIZE,
  DASHBOARD_MONTHS,
  DASHBOARD_LATEST,
} = require('../config/constants');

const checkoutSchema = z.object({
  donor: z.object({
    name: z.string().trim().min(1, 'Name is required'),
    email: z.email('Enter a valid email').trim().toLowerCase(),
    phone: z
      .string()
      .trim()
      .nullish()
      .transform((value) => value ?? ''),
    country: z
      .string()
      .trim()
      .max(80, 'That country name is too long')
      .nullish()
      .transform((value) => value ?? ''),
  }),
  // Optional: the person the gift is given in memory of (printed on the receipt).
  inMemoryOf: z
    .string()
    .trim()
    .max(120, 'That name is too long')
    .nullish()
    .transform((value) => value ?? ''),
  items: z
    .array(
      z.object({
        fund: objectId,
        amount: z
          .number()
          .int('Amounts must be whole cents')
          .min(DONATION_MIN_CENTS, `The minimum gift is ${DONATION_MIN_CENTS / 100} dollar`)
          .max(DONATION_MAX_CENTS, 'That amount is too large'),
      }),
    )
    .min(1, 'Choose at least one fund'),
  frequency: z.enum(DONATION_FREQUENCIES),
  // Optional: the page to return to when the donor cancels on Stripe.
  returnPath: z.string().trim().startsWith('/').optional(),
});

const frontendUrl = () => (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, '');

// ---------------------------------------------------------------------------------------------
// Public: /api/donations
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

publicRouter.post(
  '/checkout',
  donationCheckoutLimiter,
  validate(checkoutSchema),
  async (req, res) => {
    const stripe = getStripe();
    if (!stripe) throw createError(503, 'Donations are not configured yet');

    const { frequency, returnPath, inMemoryOf } = req.body;
    let { donor } = req.body;

    // A signed in donor: the gift belongs to the account, uses the account email, and goes on the
    // donor's one Stripe customer (created on the first signed in gift) so every card and monthly
    // gift sits together for the Update card button.
    const account = await optionalDonor(req);
    let customerId = '';
    if (account) {
      donor = { ...donor, email: account.email };
      customerId = account.stripeCustomerId || '';
      if (!customerId) {
        try {
          const customer = await stripe.customers.create({
            email: account.email,
            name: donor.name,
            phone: donor.phone || undefined,
            metadata: { donorId: String(account._id) },
          });
          customerId = customer.id;
          await Donor.updateOne(
            { _id: account._id, stripeCustomerId: { $in: ['', null] } },
            { $set: { stripeCustomerId: customerId } },
          );
        } catch (err) {
          // Never block the gift: Stripe makes its own customer from the email instead.
          console.error('Stripe customer create failed:', err.message);
          customerId = '';
        }
      }
    }

    // Merge repeated funds, then check every fund exists and is active.
    const amounts = new Map();
    for (const item of req.body.items) {
      amounts.set(item.fund, (amounts.get(item.fund) || 0) + item.amount);
    }
    const funds = await Fund.find({ _id: { $in: [...amounts.keys()] }, active: true });
    if (funds.length !== amounts.size) throw createError(400, 'One of the funds is not available');

    // Keep the order the donor chose.
    const fundsById = new Map(funds.map((fund) => [String(fund._id), fund]));
    const items = [...amounts].map(([fundId, amount]) => ({
      fund: fundsById.get(fundId)._id,
      name: fundsById.get(fundId).name,
      amount,
    }));
    const total = items.reduce((sum, item) => sum + item.amount, 0);
    const donationId = new mongoose.Types.ObjectId();
    const metadata = { donationId: String(donationId) };
    const monthly = frequency === 'monthly';

    let session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: monthly ? 'subscription' : 'payment',
        ...(customerId ? { customer: customerId } : { customer_email: donor.email }),
        // One line item per fund, priced inline: no Stripe product or price ids anywhere.
        line_items: items.map((item) => ({
          quantity: 1,
          price_data: {
            currency: CURRENCY,
            unit_amount: item.amount,
            product_data: { name: item.name },
            ...(monthly ? { recurring: { interval: 'month' } } : {}),
          },
        })),
        metadata,
        ...(monthly
          ? { subscription_data: { metadata } }
          : { payment_intent_data: { metadata }, submit_type: 'donate' }),
        success_url: `${frontendUrl()}${DONATE_SUCCESS_PATH}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendUrl()}${returnPath || DONATE_CANCEL_PATH}`,
      });
    } catch (err) {
      console.error('Stripe checkout failed:', err.message);
      throw createError(502, 'The payment page could not be opened, please try again');
    }

    await Donation.create({
      _id: donationId,
      donor,
      inMemoryOf,
      items,
      total,
      currency: CURRENCY,
      frequency,
      status: 'pending',
      stripeSessionId: session.id,
      livemode: Boolean(session.livemode),
      donorAccount: account ? account._id : null,
    });
    res.json({ url: session.url });
  },
);

// Called by the thank you page. Checks the session with Stripe and records the payment if the
// webhook has not arrived yet (idempotent by session id).
publicRouter.get('/session/:id', async (req, res) => {
  let donation = await Donation.findOne({ stripeSessionId: req.params.id });
  if (!donation) throw createError(404, 'Donation not found');

  const stripe = getStripe();
  if (donation.status === 'pending' && stripe) {
    try {
      const session = await stripe.checkout.sessions.retrieve(req.params.id);
      donation = (await recordPaidSession(session)) || donation;
    } catch (err) {
      // Show the stored state; the webhook will still settle it.
      console.error('Stripe session lookup failed:', err.message);
    }
  }

  // Which prompt the thank you page shows: "View in my account" (linked), "Sign in to see this
  // gift" (an account exists for the email) or "Create an account" (none).
  const accountExists = donation.donorAccount
    ? true
    : Boolean(await Donor.exists({ email: donation.donor.email }));
  res.json({
    donation: {
      email: donation.donor.email,
      account: donation.donorAccount ? 'linked' : accountExists ? 'exists' : 'none',
      status: donation.status,
      total: donation.total,
      currency: donation.currency,
      receiptNumber: donation.receiptNumber,
      frequency: donation.frequency,
      items: donation.items.map((item) => ({
        fund: String(item.fund),
        name: item.name,
        amount: item.amount,
      })),
    },
  });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/donations
// ---------------------------------------------------------------------------------------------

const adminRouter = Router();
// The donor screen opens and resends a gift's receipt, so donors reach those two as well.
adminRouter.use(requirePermission('donations', 'donors'));
adminRouter.param('id', validateIdParam);

function parseDate(value, name) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw createError(400, `${name} must be a date`);
  return date;
}

function dateRange(query) {
  const from = query.from ? rangeBound(query.from, 'from') : undefined;
  const to = query.to ? rangeBound(query.to, 'to', { endOfDay: true }) : undefined;
  return { from, to };
}

// Filters on the gift itself (search, frequency, account). Dates and status are added by the
// callers that need them.
function giftFilter(query) {
  const filter = searchFilter(query.search, ['donor.name', 'donor.email', 'receiptNumber']) || {};
  if (DONATION_FREQUENCIES.includes(query.frequency)) filter.frequency = query.frequency;
  if (query.account === 'yes') filter.donorAccount = { $ne: null };
  if (query.account === 'guest') filter.donorAccount = null;
  return filter;
}

// Dates are Sydney days on when the gift was made (2026-12-08 as `to` includes the whole day).
function donationFilter(query) {
  const filter = giftFilter(query);
  if (DONATION_STATUSES.includes(query.status)) filter.status = query.status;
  const { from, to } = dateRange(query);
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lt = to;
  }
  return filter;
}

adminRouter.get('/', allow('donations'), async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = donationFilter(req.query);
  const [items, total, paid] = await Promise.all([
    Donation.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit),
    Donation.countDocuments(filter),
    // Money actually paid in the date range (renewals in the month they were paid, refunds
    // out), from the same helper as the dashboard, so the two always agree.
    sumPayments(giftFilter(req.query), dateRange(req.query)),
  ]);
  res.json({
    ...paged(serialize(items), total, paging),
    paid: { total: paid.total, payments: paid.count },
    testMode: isTestMode(),
  });
});

adminRouter.get('/export', allow('donations'), async (req, res) => {
  const donations = await Donation.find(donationFilter(req.query)).sort({ createdAt: -1 }).lean();
  const money = (cents) => (cents / 100).toFixed(2);
  const rows = donations.map((donation) => [
    donation.createdAt,
    donation.receiptNumber,
    donation.donor.name,
    donation.donor.email,
    donation.donor.phone,
    donation.donor.country || '',
    donation.inMemoryOf || '',
    donation.items.map((item) => `${item.name} ${money(item.amount)}`),
    money(donation.total),
    donation.currency.toUpperCase(),
    donation.frequency,
    donation.status,
    donation.renewals.length,
    donation.emailStatus,
    donation.livemode ? 'live' : 'test',
    donation.stripeSessionId,
  ]);
  sendCsv(
    res,
    `donations-${new Date().toISOString().slice(0, 10)}.csv`,
    [
      'Date',
      'Receipt',
      'Name',
      'Email',
      'Phone',
      'Country',
      'In memory of',
      'Funds',
      'Total',
      'Currency',
      'Frequency',
      'Status',
      'Renewals',
      'Receipt email',
      'Mode',
      'Stripe session',
    ],
    rows,
  );
});

// A plain day (2026-07-01) is a Sydney day; anything else is read as an exact time.
function rangeBound(value, name, { endOfDay = false } = {}) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (day) {
    const [year, month, date] = day.slice(1).map(Number);
    return zonedMidnight(year, month, date + (endOfDay ? 1 : 0));
  }
  return parseDate(value, name);
}

// Everything the CMS donations dashboard shows, for payments paid from `from` up to and
// including the day `to`. Both optional (all time). Only paid money counts; refunds are out.
adminRouter.get('/stats', allow('donations'), async (req, res) => {
  const { from, to } = dateRange(req.query);
  if (from && to && from >= to) throw createError(400, 'from must be before to');
  const stats = await dashboardStats({
    from,
    to,
    months: DASHBOARD_MONTHS,
    latest: DASHBOARD_LATEST,
  });
  res.json({
    stats: { ...stats, latest: serialize(stats.latest) },
    range: { from: from || null, to: to || null },
    testMode: isTestMode(),
  });
});

// One payment of a donation: the first payment, or the renewal for ?invoice=.
async function findPayment(donation, invoice) {
  const rows = await paymentRows({ _id: donation._id });
  const payment = rows.find((row) => (invoice ? row.invoice === invoice : !row.renewal));
  if (!payment) throw createError(404, 'Receipt not found');
  return payment;
}

adminRouter.get('/:id/receipt', async (req, res) => {
  const donation = await Donation.findById(req.params.id);
  if (!donation) throw createError(404, 'donation not found');
  const payment = await findPayment(donation, req.query.invoice ? String(req.query.invoice) : null);
  sendPdf(res, receiptFilename(payment), await receiptPdf(payment));
});

// Emails the receipt again (with the PDF) and records the new email status.
adminRouter.post('/:id/resend-receipt', async (req, res) => {
  const donation = await Donation.findById(req.params.id);
  if (!donation) throw createError(404, 'donation not found');
  const invoice = (req.body && req.body.invoice) || req.query.invoice || null;
  await findPayment(donation, invoice ? String(invoice) : null);

  if (invoice) {
    const renewal = donation.renewals.find((entry) => entry.stripeInvoiceId === String(invoice));
    const emailStatus = await sendDonationReceipt(donation, { renewal });
    await Donation.updateOne(
      { _id: donation._id, 'renewals.stripeInvoiceId': renewal.stripeInvoiceId },
      { $set: { 'renewals.$.emailStatus': emailStatus } },
    );
    return res.json({ emailStatus });
  }
  const emailStatus = await sendDonationReceipt(donation);
  await Donation.updateOne({ _id: donation._id }, { $set: { emailStatus } });
  res.json({ emailStatus });
});

adminRouter.get('/:id', allow('donations'), async (req, res) => {
  const donation = await Donation.findById(req.params.id);
  if (!donation) throw createError(404, 'donation not found');
  res.json({ donation: serialize(donation) });
});

module.exports = { publicRouter, adminRouter };
