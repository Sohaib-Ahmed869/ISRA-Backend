const Donation = require('../models/Donation');
const { sendDonationReceipt } = require('./mailer');
const { RECEIPT_PREFIX } = require('../config/constants');

const idOf = (value) => (value && typeof value === 'object' ? value.id : value) || '';

// ISRA-20261208-1A2B3C: date paid plus the tail of the donation id, so it is unique without
// a counter collection.
function buildReceiptNumber(donation, paidAt) {
  const date = paidAt.toISOString().slice(0, 10).replace(/-/g, '');
  return `${RECEIPT_PREFIX}-${date}-${String(donation._id).slice(-6).toUpperCase()}`;
}

function findBySession(session) {
  return Donation.findOne({ stripeSessionId: session.id });
}

// Marks the donation for a Checkout Session as paid and sends the receipt.
// Idempotent by session id: the webhook and the thank you page may both call this, in any
// order and more than once; only the call that flips pending -> paid sends the receipt.
async function recordPaidSession(session) {
  const existing = await findBySession(session);
  if (!existing) return null;
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    return existing;
  }

  const paidAt = new Date();
  const donation = await Donation.findOneAndUpdate(
    { _id: existing._id, status: { $in: ['pending', 'failed'] } },
    {
      $set: {
        status: 'paid',
        paidAt,
        receiptNumber: buildReceiptNumber(existing, paidAt),
        stripePaymentIntentId: idOf(session.payment_intent),
        stripeCustomerId: idOf(session.customer),
        stripeSubscriptionId: idOf(session.subscription),
        livemode: Boolean(session.livemode),
      },
    },
    { returnDocument: 'after' },
  );
  // Someone else already recorded it.
  if (!donation) return findBySession(session);

  donation.emailStatus = await sendDonationReceipt(donation);
  await donation.save();
  return donation;
}

// Checkout Session expired or its delayed payment failed.
async function recordFailedSession(session) {
  return Donation.findOneAndUpdate(
    { stripeSessionId: session.id, status: 'pending' },
    { $set: { status: 'failed' } },
    { returnDocument: 'after' },
  );
}

function invoiceSubscriptionId(invoice) {
  return (
    idOf(invoice.subscription) ||
    idOf(invoice.parent && invoice.parent.subscription_details?.subscription)
  );
}

// invoice.paid for a monthly gift. The first invoice belongs to the Checkout Session itself;
// every later one is stored as a renewal (once per invoice id).
async function recordRenewal(invoice) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId || invoice.billing_reason === 'subscription_create') return null;

  const renewal = {
    stripeInvoiceId: invoice.id,
    amount: invoice.amount_paid,
    paidAt: new Date(),
  };
  const donation = await Donation.findOneAndUpdate(
    { stripeSubscriptionId: subscriptionId, 'renewals.stripeInvoiceId': { $ne: invoice.id } },
    { $push: { renewals: renewal } },
    { returnDocument: 'after' },
  );
  if (donation) await sendDonationReceipt(donation, { renewal });
  return donation;
}

async function recordSubscriptionCancelled(subscription) {
  return Donation.findOneAndUpdate(
    { stripeSubscriptionId: subscription.id },
    { $set: { status: 'cancelled' } },
    { returnDocument: 'after' },
  );
}

async function recordRefund(charge) {
  const paymentIntentId = idOf(charge.payment_intent);
  if (!paymentIntentId || !charge.refunded) return null;
  return Donation.findOneAndUpdate(
    { stripePaymentIntentId: paymentIntentId },
    { $set: { status: 'refunded' } },
    { returnDocument: 'after' },
  );
}

module.exports = {
  buildReceiptNumber,
  recordPaidSession,
  recordFailedSession,
  recordRenewal,
  recordSubscriptionCancelled,
  recordRefund,
};
