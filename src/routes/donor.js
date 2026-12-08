const { Router } = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Donor = require('../models/Donor');
const Donation = require('../models/Donation');
const { signDonorToken, requireDonor } = require('../middleware/auth');
const { validate, validateIdParam, z } = require('../middleware/validate');
const {
  donorRegisterLimiter,
  donorLoginLimiter,
  donorVerifyLimiter,
  donorResendCodeLimiter,
  donorForgotPasswordLimiter,
  donorResetPasswordLimiter,
} = require('../middleware/rateLimit');
const { verifyRecaptcha } = require('../services/recaptcha');
const { issueCode, checkCode } = require('../services/donorCodes');
const { sendDonorCode } = require('../services/mailer');
const {
  donorSummary,
  pagedPaymentRows,
  paymentRows,
  financialYears,
  monthlyGifts,
  linkEarlierGifts,
} = require('../services/giving');
const {
  pauseGift,
  resumeGift,
  cancelGift,
  billingPortalUrl,
} = require('../services/monthlyActions');
const {
  receiptPdf,
  statementPdf,
  receiptFilename,
  statementFilename,
  sendPdf,
} = require('../services/receiptPdf');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged } = require('../utils/paginate');
const { parseFy } = require('../utils/financialYear');
const { createError } = require('../utils/httpError');
const {
  BCRYPT_ROUNDS,
  MIN_PASSWORD_LENGTH,
  DONOR_CODE_LENGTH,
  DONOR_PAGE_SIZE,
  DONOR_MONTHLY_PATH,
  LOCAL_FRONTEND_URL,
} = require('../config/constants');

const router = Router();
router.param('id', validateIdParam);
router.param('donationId', validateIdParam);

// Donor data is private: never cached by a browser or proxy.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

const email = z.email('Enter a valid email').trim().toLowerCase();
const name = (label) => z.string().trim().min(1, `${label} is required`).max(100);
const newPassword = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Passwords need at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(128, 'That password is too long');
const code = z
  .string()
  .trim()
  .regex(new RegExp(`^\\d{${DONOR_CODE_LENGTH}}$`), `Enter the ${DONOR_CODE_LENGTH} digit code`);
const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value ?? '');

const registerSchema = z.object({
  firstName: name('First name'),
  lastName: name('Last name'),
  email,
  password: newPassword,
  phone: optionalText(40),
  recaptchaToken: z.string().nullish(),
});

const emailOnlySchema = z.object({ email });
const verifySchema = z.object({ email, code });
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});
const forgotSchema = z.object({ email, recaptchaToken: z.string().nullish() });
const resetSchema = z.object({ email, code, password: newPassword });

// Only name, phone and address can change. Email, password and everything else are dropped.
const profileSchema = z.object({
  firstName: name('First name').optional(),
  lastName: name('Last name').optional(),
  phone: z.string().trim().max(40).optional(),
  address: z
    .object({
      street: z.string().trim().max(200).optional(),
      suburb: z.string().trim().max(100).optional(),
      state: z.string().trim().max(100).optional(),
      postcode: z.string().trim().max(20).optional(),
      country: z.string().trim().max(100).optional(),
    })
    .optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword,
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const WRONG_CODE = 'That code is not right or has expired';
const FORGOT_MESSAGE =
  'If an account exists for that email, we have sent a code to reset the password.';
const RESEND_MESSAGE = 'If that email is waiting to be verified, we have sent a new code.';

// What a donor sees about their own account.
function publicDonor(donor) {
  const plain = serialize(donor);
  return {
    id: plain.id,
    firstName: plain.firstName,
    lastName: plain.lastName,
    email: plain.email,
    phone: plain.phone,
    address: plain.address,
    emailVerified: Boolean(plain.emailVerifiedAt),
    emailVerifiedAt: plain.emailVerifiedAt,
    createdAt: plain.createdAt,
  };
}

function signedIn(donor) {
  return { token: signDonorToken(donor), donor: publicDonor(donor) };
}

const hashPassword = (password) => bcrypt.hash(password, BCRYPT_ROUNDS);

// Runs work after the response without letting a failure escape. Used where waiting would let
// response times reveal whether an email has an account.
function inBackground(label, work) {
  work().catch((err) => console.error(`${label} failed:`, err.message));
}

// ---------------------------------------------------------------------------------------------
// Public: create, verify, sign in, reset
// ---------------------------------------------------------------------------------------------

router.post('/register', donorRegisterLimiter, validate(registerSchema), async (req, res) => {
  await verifyRecaptcha(req.body.recaptchaToken, req.ip);
  const { firstName, lastName, email: address, password, phone } = req.body;

  let donor = await Donor.findOne({ email: address });
  if (donor && donor.emailVerifiedAt) {
    throw createError(
      409,
      'An account with this email already exists. Sign in or reset your password.',
    );
  }

  const passwordHash = await hashPassword(password);
  if (donor) {
    // Unverified account: start again with the new details. Any earlier session is signed out.
    Object.assign(donor, {
      firstName,
      lastName,
      phone,
      passwordHash,
      passwordChangedAt: new Date(),
    });
    await donor.save();
  } else {
    donor = await Donor.create({ firstName, lastName, email: address, phone, passwordHash });
  }

  const verifyCode = await issueCode(donor._id, 'verify');
  await sendDonorCode(donor, verifyCode, 'verify');
  res
    .status(201)
    .json({ email: donor.email, message: 'We have sent a 6 digit code to your email.' });
});

router.post('/verify', donorVerifyLimiter, validate(verifySchema), async (req, res) => {
  const donor = await Donor.findOne({ email: req.body.email });
  if (!donor || !(await checkCode(donor._id, 'verify', req.body.code))) {
    throw createError(400, WRONG_CODE);
  }

  donor.emailVerifiedAt = donor.emailVerifiedAt || new Date();
  donor.lastLoginAt = new Date();
  await donor.save();
  // Every earlier gift made with this (now verified) email shows in the account.
  await linkEarlierGifts(donor);
  res.json(signedIn(await Donor.findById(donor._id)));
});

router.post('/resend-code', donorResendCodeLimiter, validate(emailOnlySchema), async (req, res) => {
  const donor = await Donor.findOne({ email: req.body.email });
  if (donor && !donor.emailVerifiedAt) {
    inBackground('Resend donor code', async () => {
      await sendDonorCode(donor, await issueCode(donor._id, 'verify'), 'verify');
    });
  }
  res.json({ message: RESEND_MESSAGE });
});

router.post('/login', donorLoginLimiter, validate(loginSchema), async (req, res) => {
  const donor = await Donor.findOne({ email: req.body.email }).select('+passwordHash');
  const ok = donor ? await bcrypt.compare(req.body.password, donor.passwordHash) : false;
  if (!ok) throw createError(401, 'Invalid email or password');

  // Unverified donors can sign in; the portal asks them to verify and links no gifts until then.
  donor.lastLoginAt = new Date();
  await donor.save();
  res.json(signedIn(donor));
});

router.post(
  '/forgot-password',
  donorForgotPasswordLimiter,
  validate(forgotSchema),
  async (req, res) => {
    await verifyRecaptcha(req.body.recaptchaToken, req.ip);
    const donor = await Donor.findOne({ email: req.body.email });
    // Same answer, and no extra waiting, whether or not the email has an account.
    if (donor) {
      inBackground('Donor reset code', async () => {
        await sendDonorCode(donor, await issueCode(donor._id, 'reset'), 'reset');
      });
    }
    res.json({ message: FORGOT_MESSAGE });
  },
);

router.post(
  '/reset-password',
  donorResetPasswordLimiter,
  validate(resetSchema),
  async (req, res) => {
    const donor = await Donor.findOne({ email: req.body.email });
    if (!donor || !(await checkCode(donor._id, 'reset', req.body.code))) {
      throw createError(400, WRONG_CODE);
    }

    donor.passwordHash = await hashPassword(req.body.password);
    donor.passwordChangedAt = new Date();
    // The code reached this inbox, which proves the donor owns the email.
    donor.emailVerifiedAt = donor.emailVerifiedAt || new Date();
    await donor.save();
    await linkEarlierGifts(donor);
    res.json({ ok: true, message: 'Your password has been changed. You can now sign in.' });
  },
);

// ---------------------------------------------------------------------------------------------
// Signed in donor
// ---------------------------------------------------------------------------------------------

router.get('/me', requireDonor, (req, res) => {
  res.json({ donor: publicDonor(req.donor) });
});

router.patch('/me', requireDonor, validate(profileSchema), async (req, res) => {
  const { address, ...fields } = req.body;
  const set = { ...fields };
  // Only the address fields that were sent change.
  for (const [key, value] of Object.entries(address || {})) set[`address.${key}`] = value;

  const donor = Object.keys(set).length
    ? await Donor.findByIdAndUpdate(
        req.donor._id,
        { $set: set },
        { returnDocument: 'after', runValidators: true },
      )
    : req.donor;
  res.json({ donor: publicDonor(donor) });
});

router.post('/me/password', requireDonor, validate(changePasswordSchema), async (req, res) => {
  const donor = await Donor.findById(req.donor._id).select('+passwordHash');
  if (!(await bcrypt.compare(req.body.currentPassword, donor.passwordHash))) {
    // 400, not 401: a wrong current password must not sign the donor out.
    throw createError(400, 'Your current password is not right');
  }

  donor.passwordHash = await hashPassword(req.body.newPassword);
  donor.passwordChangedAt = new Date();
  await donor.save();
  // Every other session is signed out; this one gets a fresh token.
  res.json(signedIn(donor));
});

// ---------------------------------------------------------------------------------------------
// Signed in donor: giving. Every read is limited to { donorAccount: req.donor._id }, and a
// record that is not the donor's own is a 404.
// ---------------------------------------------------------------------------------------------

const frontendUrl = () => (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, '');
const mine = (req) => ({ donorAccount: req.donor._id });

// One payment as the donor sees it.
function publicPayment(row) {
  const plain = serialize(row);
  return {
    donationId: plain.donationId,
    invoice: plain.invoice || null,
    renewal: plain.renewal,
    paidAt: plain.paidAt,
    amount: plain.amount,
    currency: plain.currency,
    frequency: plain.frequency,
    receiptNumber: plain.receiptNumber,
    status: plain.paymentStatus,
    funds: (plain.items || []).map((item) => ({
      fund: item.fund,
      name: item.name,
      amount: item.amount,
    })),
  };
}

function publicMonthly({ gift, totalPaid, payments, lastPaidAt }) {
  return {
    id: String(gift._id),
    funds: gift.items.map((item) => ({
      fund: String(item.fund),
      name: item.name,
      amount: item.amount,
    })),
    amount: gift.total,
    currency: gift.currency,
    status: gift.subscriptionStatus,
    startedAt: gift.paidAt,
    nextPaymentAt: gift.subscriptionStatus === 'cancelled' ? null : gift.nextPaymentAt,
    lastPaidAt,
    totalPaid,
    payments,
    cancelledAt: gift.cancelledAt,
  };
}

async function ownGift(req) {
  const gift = await Donation.findOne({ _id: req.params.id, ...mine(req) });
  if (!gift) throw createError(404, 'Monthly gift not found');
  return gift;
}

async function monthlyResponse(req, gift) {
  const { items } = await monthlyGifts({ _id: gift._id, ...mine(req) });
  return { gift: items[0] ? publicMonthly(items[0]) : null };
}

router.get('/summary', requireDonor, async (req, res) => {
  const summary = await donorSummary(req.donor._id);
  res.json({
    summary: {
      ...summary,
      recent: summary.recent.map(publicPayment),
    },
  });
});

router.get('/donations', requireDonor, async (req, res) => {
  const paging = parsePaging(req.query, DONOR_PAGE_SIZE);
  const range = req.query.fy ? parseFy(req.query.fy) : null;
  let extraMatch = null;
  if (req.query.fund) {
    if (!mongoose.isValidObjectId(req.query.fund)) throw createError(400, 'Unknown fund');
    extraMatch = { 'items.fund': new mongoose.Types.ObjectId(String(req.query.fund)) };
  }
  const [{ items, total }, years, funds] = await Promise.all([
    pagedPaymentRows(mine(req), range ? { from: range.start, to: range.end } : undefined, {
      skip: paging.skip,
      limit: paging.limit,
      extraMatch,
      includeRefunded: true,
    }),
    financialYears(mine(req)),
    Donation.aggregate([
      { $match: { ...mine(req), paidAt: { $ne: null } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.fund', name: { $last: '$items.name' } } },
      { $sort: { name: 1 } },
    ]),
  ]);
  res.json({
    ...paged(items.map(publicPayment), total, paging),
    filters: {
      financialYears: years.map((year) => year.fy),
      funds: funds.map((fund) => ({ id: String(fund._id), name: fund.name })),
    },
  });
});

router.get('/monthly', requireDonor, async (req, res) => {
  const { items } = await monthlyGifts(mine(req));
  res.json({ items: items.map(publicMonthly) });
});

router.post('/monthly/:id/pause', requireDonor, async (req, res) => {
  const gift = await pauseGift(await ownGift(req));
  res.json(await monthlyResponse(req, gift));
});

router.post('/monthly/:id/resume', requireDonor, async (req, res) => {
  const gift = await resumeGift(await ownGift(req));
  res.json(await monthlyResponse(req, gift));
});

router.post('/monthly/:id/cancel', requireDonor, async (req, res) => {
  const name = `${req.donor.firstName} ${req.donor.lastName}`.trim();
  const gift = await cancelGift(await ownGift(req), { by: 'donor', userId: null, name });
  res.json(await monthlyResponse(req, gift));
});

// Stripe's secure page to update the card, for the donor's Stripe customer. Optional body
// { donationId } picks the customer of one monthly gift.
router.post('/billing-portal', requireDonor, async (req, res) => {
  let customerId = req.donor.stripeCustomerId;
  const donationId = req.body && req.body.donationId;
  if (donationId) {
    if (!mongoose.isValidObjectId(donationId)) throw createError(404, 'Monthly gift not found');
    const gift = await Donation.findOne({ _id: donationId, ...mine(req) });
    if (!gift) throw createError(404, 'Monthly gift not found');
    customerId = gift.stripeCustomerId || customerId;
  }
  if (!customerId) {
    const latest = await Donation.findOne({
      ...mine(req),
      stripeCustomerId: { $nin: ['', null] },
    }).sort({ paidAt: -1 });
    customerId = latest ? latest.stripeCustomerId : '';
  }
  const url = await billingPortalUrl(customerId, `${frontendUrl()}${DONOR_MONTHLY_PATH}`);
  res.json({ url });
});

// Receipt PDF for one payment. ?invoice= picks a monthly renewal.
router.get('/receipts/:donationId', requireDonor, async (req, res) => {
  const owned = await Donation.exists({ _id: req.params.donationId, ...mine(req) });
  if (!owned) throw createError(404, 'Receipt not found');
  const rows = await paymentRows({ _id: owned._id });
  const invoice = req.query.invoice ? String(req.query.invoice) : null;
  const payment = rows.find((row) => (invoice ? row.invoice === invoice : !row.renewal));
  if (!payment) throw createError(404, 'Receipt not found');
  sendPdf(res, receiptFilename(payment), await receiptPdf(payment));
});

// Statement PDF for one Australian financial year (1 July to 30 June), written 2025-26.
router.get('/statements/:fy', requireDonor, async (req, res) => {
  const { fy, start, end } = parseFy(req.params.fy);
  const payments = await paymentRows(mine(req), { from: start, to: end }, { sort: { paidAt: 1 } });
  const pdf = await statementPdf({
    name: `${req.donor.firstName} ${req.donor.lastName}`.trim(),
    email: req.donor.email,
    fy,
    payments,
  });
  sendPdf(res, statementFilename(fy), pdf);
});

module.exports = router;
