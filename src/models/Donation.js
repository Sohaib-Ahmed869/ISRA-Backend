const { Schema, model } = require('mongoose');
const {
  CURRENCY,
  DONATION_FREQUENCIES,
  DONATION_STATUSES,
  EMAIL_STATUSES,
} = require('../config/constants');

// All money is stored in integer cents.
const cents = {
  type: Number,
  required: true,
  validate: { validator: Number.isInteger, message: 'Amounts must be whole cents' },
};

const itemSchema = new Schema(
  {
    fund: { type: Schema.Types.ObjectId, ref: 'Fund', required: true },
    // Fund name at the time of the gift, so receipts survive later renames.
    name: { type: String, trim: true, default: '' },
    amount: cents,
  },
  { _id: false },
);

const renewalSchema = new Schema(
  { stripeInvoiceId: String, amount: Number, paidAt: Date },
  { _id: false },
);

const donationSchema = new Schema(
  {
    donor: {
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, lowercase: true, trim: true },
      phone: { type: String, trim: true, default: '' },
    },
    items: { type: [itemSchema], default: [] },
    total: cents,
    currency: { type: String, default: CURRENCY },
    frequency: { type: String, enum: DONATION_FREQUENCIES, default: 'one_off' },
    status: { type: String, enum: DONATION_STATUSES, default: 'pending', index: true },
    stripeSessionId: { type: String, required: true, unique: true },
    stripePaymentIntentId: { type: String, default: '' },
    stripeCustomerId: { type: String, default: '' },
    stripeSubscriptionId: { type: String, default: '', index: true },
    receiptNumber: { type: String, default: '' },
    emailStatus: { type: String, enum: EMAIL_STATUSES, default: 'pending' },
    livemode: { type: Boolean, default: false },
    paidAt: { type: Date, default: null },
    // Monthly gifts: one entry per renewal invoice after the first payment.
    renewals: { type: [renewalSchema], default: [] },
  },
  { timestamps: true },
);

module.exports = model('Donation', donationSchema);
