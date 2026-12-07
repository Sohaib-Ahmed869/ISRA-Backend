const { Router } = require('express');
const bcrypt = require('bcryptjs');
const Donor = require('../models/Donor');
const { signDonorToken, requireDonor } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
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
const { serialize } = require('../utils/serialize');
const { createError } = require('../utils/httpError');
const { BCRYPT_ROUNDS, MIN_PASSWORD_LENGTH, DONOR_CODE_LENGTH } = require('../config/constants');

const router = Router();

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
  res.json(signedIn(donor));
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

module.exports = router;
