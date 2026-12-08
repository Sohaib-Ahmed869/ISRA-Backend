const { Schema, model } = require('mongoose');
const { DEFAULT_COUNTRY, DONOR_CODE_PURPOSES } = require('../config/constants');

// A donor account on the public site. A separate collection from staff Users: a donor can never
// reach the CMS. Totals are never stored here; they are always calculated from Donation records.
const addressSchema = new Schema(
  {
    street: { type: String, trim: true, default: '' },
    suburb: { type: String, trim: true, default: '' },
    state: { type: String, trim: true, default: '' },
    postcode: { type: String, trim: true, default: '' },
    country: { type: String, trim: true, default: DEFAULT_COUNTRY },
  },
  { _id: false },
);

const donorSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    // Tokens issued before this moment are refused, so a password change or reset signs out
    // every other session.
    passwordChangedAt: { type: Date, default: null },
    phone: { type: String, trim: true, default: '' },
    address: { type: addressSchema, default: () => ({}) },
    // Earlier gifts with this email are linked only once this is set.
    emailVerifiedAt: { type: Date, default: null },

    // One active 6 digit code at a time, for verifying the email or resetting the password.
    codeHash: { type: String, default: null, select: false },
    codePurpose: {
      type: String,
      enum: [...DONOR_CODE_PURPOSES, null],
      default: null,
      select: false,
    },
    codeExpiresAt: { type: Date, default: null, select: false },
    codeAttempts: { type: Number, default: 0, select: false },

    stripeCustomerId: { type: String, default: '' },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = model('Donor', donorSchema);
