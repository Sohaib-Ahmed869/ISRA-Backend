const crypto = require('node:crypto');
const Donation = require('../models/Donation');
const { getStripe } = require('../config/stripe');
const { sendDonationReceipt, sendMonthlyGiftChange } = require('./mailer');
const { linkPaidGift } = require('./giving');
const { reportPaymentEvent } = require('./calciteWatch');
const { RECEIPT_PREFIX } = require('../config/constants');

const idOf = (value) => (value && typeof value === 'object' ? value.id : value) || '';
const fromUnix = (seconds) => (seconds ? new Date(seconds * 1000) : null);

const receiptDate = (paidAt) => paidAt.toISOString().slice(0, 10).replace(/-/g, '');

// ISRA-20261208-1A2B3C: date paid plus the tail of the donation id, so it is unique without
// a counter collection.
function buildReceiptNumber(donation, paidAt) {
  return `${RECEIPT_PREFIX}-${receiptDate(paidAt)}-${String(donation._id).slice(-6).toUpperCase()}`;
}

// Each monthly renewal has its own receipt number: date paid plus a short hash of the invoice id.
function buildRenewalReceiptNumber(invoiceId, paidAt) {
  const tail = crypto.createHash('sha256').update(String(invoiceId)).digest('hex').slice(0, 6);
  return `${RECEIPT_PREFIX}-${receiptDate(paidAt)}-${tail.toUpperCase()}`;
}

function findBySession(session) {
  return Donation.findOne({ stripeSessionId: session.id });
}

// ---------------------------------------------------------------------------------------------
// Monthly gift status
// ---------------------------------------------------------------------------------------------

// Stripe subscription -> our subscriptionStatus (null when there is nothing to record yet).
function statusFromSubscription(subscription) {
  if (['canceled', 'incomplete_expired'].includes(subscription.status)) return 'cancelled';
  if (subscription.pause_collection) return 'paused';
  if (['past_due', 'unpaid'].includes(subscription.status)) return 'past_due';
  if (['active', 'trialing'].includes(subscription.status)) return 'active';
  return null;
}

// The subscription's current period end (the next charge). Newer Stripe API versions keep it on
// the subscription item.
function periodEnd(subscription) {
  const item = subscription.items && subscription.items.data && subscription.items.data[0];
  return fromUnix(subscription.current_period_end || (item && item.current_period_end));
}

function changeEmailFor(previous, next) {
  if (next === 'cancelled') return 'cancelled';
  if (next === 'paused') return 'paused';
  if (previous === 'paused' && next === 'active') return 'resumed';
  return null;
}

// Moves a paid monthly gift to `status`. Only the call that actually changes the status sends
// the confirmation email, so the portal action and the webhook that follows it never double up.
// Cancelled is final. Returns { donation, changed }.
async function applySubscriptionStatus(filter, status, { nextPaymentAt, cancelledBy } = {}) {
  // Only a gift that was actually paid (rule 4: a started but unpaid gift is never active).
  const current = await Donation.findOne({
    ...filter,
    frequency: 'monthly',
    paidAt: { $ne: null },
  });
  if (!current) return { donation: null, changed: false };
  const previous = current.subscriptionStatus;

  const set = {};
  if (nextPaymentAt !== undefined && previous !== 'cancelled') set.nextPaymentAt = nextPaymentAt;
  const changed = Boolean(status) && status !== previous && previous !== 'cancelled';
  if (changed) {
    set.subscriptionStatus = status;
    if (status === 'cancelled') {
      set.cancelledAt = new Date();
      set.cancelledBy = cancelledBy || { by: 'stripe', userId: null, name: '' };
      set.nextPaymentAt = null;
    }
  }
  if (!Object.keys(set).length) return { donation: current, changed: false };

  const donation = await Donation.findOneAndUpdate(
    { _id: current._id, subscriptionStatus: previous },
    { $set: set },
    { returnDocument: 'after' },
  );
  // Someone else changed it first.
  if (!donation) return { donation: await Donation.findById(current._id), changed: false };

  if (changed) {
    const kind = changeEmailFor(previous, status);
    if (kind) await sendMonthlyGiftChange(donation, kind);
  }
  return { donation, changed };
}

// Reads the next payment date from Stripe after the first payment. Never fails the payment.
async function syncNextPayment(donation) {
  const stripe = getStripe();
  if (!stripe || !donation.stripeSubscriptionId) return donation;
  try {
    const subscription = await stripe.subscriptions.retrieve(donation.stripeSubscriptionId);
    const next = periodEnd(subscription);
    if (!next) return donation;
    return (
      (await Donation.findOneAndUpdate(
        { _id: donation._id },
        { $set: { nextPaymentAt: next } },
        { returnDocument: 'after' },
      )) || donation
    );
  } catch (err) {
    console.error('Stripe subscription lookup failed:', err.message);
    return donation;
  }
}

// ---------------------------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------------------------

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
  const monthly = existing.frequency === 'monthly';
  let donation = await Donation.findOneAndUpdate(
    { _id: existing._id, status: { $in: ['pending', 'failed'] } },
    {
      $set: {
        status: 'paid',
        paidAt,
        receiptNumber: buildReceiptNumber(existing, paidAt),
        stripePaymentIntentId: idOf(session.payment_intent) || existing.stripePaymentIntentId,
        stripeCustomerId: idOf(session.customer),
        stripeSubscriptionId: idOf(session.subscription),
        livemode: Boolean(session.livemode),
        // A monthly gift becomes active only once its first payment has succeeded.
        ...(monthly ? { subscriptionStatus: 'active' } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  // Someone else already recorded it.
  if (!donation) return findBySession(session);
  // Once per gift, whichever of the webhook and the thank you page records it. For a monthly gift
  // this is its first payment, so invoice.paid for subscription_create does not report again.
  reportPaymentEvent('payment_ok');

  // A guest gift whose email belongs to a verified donor shows in their account straight away.
  donation = await linkPaidGift(donation);
  if (monthly) donation = await syncNextPayment(donation);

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

// ---------------------------------------------------------------------------------------------
// Invoices (monthly gifts)
// ---------------------------------------------------------------------------------------------

function invoiceSubscriptionId(invoice) {
  return (
    idOf(invoice.subscription) ||
    idOf(invoice.parent && invoice.parent.subscription_details?.subscription)
  );
}

// The PaymentIntent behind an invoice, so a later refund can find the payment. Newer Stripe API
// versions list it under invoice.payments, which webhooks do not include, so ask Stripe then.
async function invoicePaymentIntent(invoice) {
  const fromPayments = (inv) => {
    const rows = (inv.payments && inv.payments.data) || [];
    const row = rows.find((entry) => entry.payment && entry.payment.payment_intent);
    return row ? idOf(row.payment.payment_intent) : '';
  };
  const direct = idOf(invoice.payment_intent) || fromPayments(invoice);
  if (direct) return direct;
  const stripe = getStripe();
  if (!stripe || !invoice.id) return '';
  try {
    return fromPayments(await stripe.invoices.retrieve(invoice.id, { expand: ['payments'] }));
  } catch (err) {
    console.error('Stripe invoice lookup failed:', err.message);
    return '';
  }
}

// The end of the period an invoice paid for, which is when the next payment is due.
function invoicePeriodEnd(invoice) {
  const line = invoice.lines && invoice.lines.data && invoice.lines.data[0];
  return fromUnix(line && line.period && line.period.end);
}

// invoice.paid for a monthly gift. The first invoice belongs to the Checkout Session itself (we
// only keep its payment reference and the next payment date); every later one is stored as a
// renewal with its own receipt number and receipt email (once per invoice id).
async function recordRenewal(invoice) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return null;
  const nextPaymentAt = invoicePeriodEnd(invoice);
  const paymentIntentId = await invoicePaymentIntent(invoice);

  if (invoice.billing_reason === 'subscription_create') {
    const set = {};
    if (nextPaymentAt) set.nextPaymentAt = nextPaymentAt;
    if (paymentIntentId) {
      await Donation.updateOne(
        { stripeSubscriptionId: subscriptionId, stripePaymentIntentId: { $in: ['', null] } },
        { $set: { stripePaymentIntentId: paymentIntentId } },
      );
    }
    if (Object.keys(set).length) {
      await Donation.updateOne(
        { stripeSubscriptionId: subscriptionId, subscriptionStatus: { $ne: 'cancelled' } },
        { $set: set },
      );
    }
    return null;
  }

  const paidAt = new Date();
  const renewal = {
    stripeInvoiceId: invoice.id,
    amount: invoice.amount_paid,
    paidAt,
    receiptNumber: buildRenewalReceiptNumber(invoice.id, paidAt),
    emailStatus: 'pending',
    stripePaymentIntentId: paymentIntentId,
  };
  const donation = await Donation.findOneAndUpdate(
    { stripeSubscriptionId: subscriptionId, 'renewals.stripeInvoiceId': { $ne: invoice.id } },
    {
      $push: { renewals: renewal },
      ...(nextPaymentAt ? { $set: { nextPaymentAt } } : {}),
    },
    { returnDocument: 'after' },
  );
  if (!donation) return null;
  // Once per renewal invoice: a repeated delivery of the same invoice never gets here.
  reportPaymentEvent('payment_ok');

  // A successful retry brings a past due gift back to active.
  await Donation.updateOne(
    { _id: donation._id, subscriptionStatus: 'past_due' },
    { $set: { subscriptionStatus: 'active' } },
  );

  const emailStatus = await sendDonationReceipt(donation, { renewal });
  return Donation.findOneAndUpdate(
    { _id: donation._id, 'renewals.stripeInvoiceId': invoice.id },
    { $set: { 'renewals.$.emailStatus': emailStatus } },
    { returnDocument: 'after' },
  );
}

// invoice.payment_failed: a renewal could not be charged. Stripe retries and emails the donor.
// The first payment failing leaves the gift pending (never active).
async function recordPaymentFailed(invoice) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId || invoice.billing_reason === 'subscription_create') return null;
  return Donation.findOneAndUpdate(
    { stripeSubscriptionId: subscriptionId, paidAt: { $ne: null }, subscriptionStatus: 'active' },
    { $set: { subscriptionStatus: 'past_due' } },
    { returnDocument: 'after' },
  );
}

// customer.subscription.updated: paused (pause_collection set), past due or active again, and
// the next payment date.
async function recordSubscriptionUpdated(subscription) {
  const { donation } = await applySubscriptionStatus(
    { stripeSubscriptionId: subscription.id },
    statusFromSubscription(subscription),
    { nextPaymentAt: periodEnd(subscription) || undefined },
  );
  return donation;
}

// customer.subscription.deleted. The gift's payments stay paid; only the monthly gift ends.
async function recordSubscriptionCancelled(subscription) {
  const { donation } = await applySubscriptionStatus(
    { stripeSubscriptionId: subscription.id },
    'cancelled',
    { cancelledBy: { by: 'stripe', userId: null, name: '' } },
  );
  return donation;
}

// charge.refunded (fully refunded): the first payment of a gift, or one monthly renewal.
async function recordRefund(charge) {
  if (!charge.refunded) return null;
  const paymentIntentId = idOf(charge.payment_intent);
  if (paymentIntentId) {
    const first = await Donation.findOneAndUpdate(
      { stripePaymentIntentId: paymentIntentId },
      { $set: { status: 'refunded' } },
      { returnDocument: 'after' },
    );
    if (first) return first;
  }

  const renewalMatch = paymentIntentId
    ? { 'renewals.stripePaymentIntentId': paymentIntentId }
    : charge.invoice
      ? { 'renewals.stripeInvoiceId': idOf(charge.invoice) }
      : null;
  if (!renewalMatch) return null;
  return Donation.findOneAndUpdate(
    renewalMatch,
    { $set: { 'renewals.$.refundedAt': new Date() } },
    { returnDocument: 'after' },
  );
}

module.exports = {
  buildReceiptNumber,
  buildRenewalReceiptNumber,
  statusFromSubscription,
  periodEnd,
  applySubscriptionStatus,
  recordPaidSession,
  recordFailedSession,
  recordRenewal,
  recordPaymentFailed,
  recordSubscriptionUpdated,
  recordSubscriptionCancelled,
  recordRefund,
};
