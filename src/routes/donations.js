const { Router } = require('express');
const mongoose = require('mongoose');
const Donation = require('../models/Donation');
const Fund = require('../models/Fund');
const { getStripe, isTestMode } = require('../config/stripe');
const { requireEditor } = require('../middleware/auth');
const { validate, validateIdParam, objectId, z } = require('../middleware/validate');
const { donationCheckoutLimiter } = require('../middleware/rateLimit');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { sendCsv } = require('../utils/csv');
const { createError } = require('../utils/httpError');
const { recordPaidSession } = require('../services/donations');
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
  }),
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

    const { donor, frequency, returnPath } = req.body;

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
        customer_email: donor.email,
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
      items,
      total,
      currency: CURRENCY,
      frequency,
      status: 'pending',
      stripeSessionId: session.id,
      livemode: Boolean(session.livemode),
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

  res.json({
    donation: {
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
adminRouter.use(requireEditor);
adminRouter.param('id', validateIdParam);

function parseDate(value, name, endOfDay = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw createError(400, `${name} must be a date`);
  // A plain day such as 2026-12-08 covers the whole day when used as the upper bound.
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) date.setUTCHours(23, 59, 59, 999);
  return date;
}

function donationFilter(query) {
  const filter = searchFilter(query.search, ['donor.name', 'donor.email', 'receiptNumber']) || {};
  if (DONATION_STATUSES.includes(query.status)) filter.status = query.status;
  if (DONATION_FREQUENCIES.includes(query.frequency)) filter.frequency = query.frequency;
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = parseDate(query.from, 'from');
    if (query.to) filter.createdAt.$lte = parseDate(query.to, 'to', true);
  }
  return filter;
}

adminRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = donationFilter(req.query);
  const [items, total] = await Promise.all([
    Donation.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit),
    Donation.countDocuments(filter),
  ]);
  res.json({ ...paged(serialize(items), total, paging), testMode: isTestMode() });
});

adminRouter.get('/export', async (req, res) => {
  const donations = await Donation.find(donationFilter(req.query)).sort({ createdAt: -1 }).lean();
  const money = (cents) => (cents / 100).toFixed(2);
  const rows = donations.map((donation) => [
    donation.createdAt,
    donation.receiptNumber,
    donation.donor.name,
    donation.donor.email,
    donation.donor.phone,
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

adminRouter.get('/:id', async (req, res) => {
  const donation = await Donation.findById(req.params.id);
  if (!donation) throw createError(404, 'donation not found');
  res.json({ donation: serialize(donation) });
});

module.exports = { publicRouter, adminRouter };
