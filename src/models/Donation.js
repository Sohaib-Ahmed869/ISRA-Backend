const { Schema, model } = require('mongoose');
const {
  CURRENCY,
  DONATION_FREQUENCIES,
  DONATION_STATUSES,
  EMAIL_STATUSES,
  SUBSCRIPTION_STATUSES,
  CANCELLED_BY,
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

// Every monthly payment after the first has its own receipt number and receipt email status.
const renewalSchema = new Schema(
  {
    stripeInvoiceId: String,
    amount: Number,
    paidAt: Date,
    receiptNumber: { type: String, default: '' },
    emailStatus: { type: String, enum: EMAIL_STATUSES, default: 'pending' },
    // Lets charge.refunded find this payment. Set when the refund arrives.
    stripePaymentIntentId: { type: String, default: '' },
    refundedAt: { type: Date, default: null },
  },
  { _id: false },
);

const donationSchema = new Schema(
  {
    donor: {
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, lowercase: true, trim: true, index: true },
      phone: { type: String, trim: true, default: '' },
      country: { type: String, trim: true, default: '' },
    },
    // Optional: the person the gift is given in memory of. Printed on the receipt only.
    inMemoryOf: { type: String, trim: true, default: '' },
    // The donor account this gift belongs to: set at checkout for a signed in donor, or when a
    // donor verifies the email the gift was made with. Null for guest gifts.
    donorAccount: { type: Schema.Types.ObjectId, ref: 'Donor', default: null, index: true },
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
    // Monthly gifts only (null for one off gifts). Becomes active when the first payment succeeds.
    subscriptionStatus: { type: String, enum: [...SUBSCRIPTION_STATUSES, null], default: null },
    // From the Stripe subscription's current period end.
    nextPaymentAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    // Who cancelled a monthly gift: the donor in the portal, staff in the CMS (with their name),
    // or Stripe (for example after failed retries or from the Stripe dashboard).
    cancelledBy: {
      by: { type: String, enum: [...CANCELLED_BY, null], default: null },
      userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      name: { type: String, default: '' },
    },
    // Monthly gifts: one entry per renewal invoice after the first payment.
    renewals: { type: [renewalSchema], default: [] },
  },
  { timestamps: true },
);

donationSchema.index({ stripePaymentIntentId: 1 });
donationSchema.index({ 'renewals.stripePaymentIntentId': 1 });
donationSchema.index({ paidAt: -1 });

module.exports = model('Donation', donationSchema);
