const { getStripe } = require('../config/stripe');
const { createError } = require('../utils/httpError');
const { applySubscriptionStatus, statusFromSubscription, periodEnd } = require('./donations');

// Pause, resume and cancel a monthly gift: Stripe first, then our record, then (only when the
// status really changed) the confirmation email. Used by the donor portal and the CMS.

function stripeOrFail() {
  const stripe = getStripe();
  if (!stripe) throw createError(503, 'Donations are not configured yet');
  return stripe;
}

function assertMonthly(donation) {
  if (donation.frequency !== 'monthly' || !donation.paidAt || !donation.stripeSubscriptionId) {
    throw createError(409, 'This is not a running monthly gift');
  }
}

async function callStripe(work) {
  try {
    return await work();
  } catch (err) {
    console.error('Stripe subscription change failed:', err.message);
    throw createError(502, 'Stripe could not make that change, please try again');
  }
}

async function pauseGift(donation) {
  assertMonthly(donation);
  if (!['active', 'past_due'].includes(donation.subscriptionStatus)) {
    throw createError(409, 'Only an active monthly gift can be paused');
  }
  const stripe = stripeOrFail();
  const subscription = await callStripe(() =>
    stripe.subscriptions.update(donation.stripeSubscriptionId, {
      pause_collection: { behavior: 'void' },
    }),
  );
  const { donation: updated } = await applySubscriptionStatus({ _id: donation._id }, 'paused', {
    nextPaymentAt: periodEnd(subscription) || undefined,
  });
  return updated;
}

async function resumeGift(donation) {
  assertMonthly(donation);
  if (donation.subscriptionStatus !== 'paused') {
    throw createError(409, 'Only a paused monthly gift can be resumed');
  }
  const stripe = stripeOrFail();
  // An empty string clears pause_collection.
  const subscription = await callStripe(() =>
    stripe.subscriptions.update(donation.stripeSubscriptionId, { pause_collection: '' }),
  );
  const status = statusFromSubscription(subscription);
  const { donation: updated } = await applySubscriptionStatus(
    { _id: donation._id },
    status === 'paused' ? 'active' : status || 'active',
    { nextPaymentAt: periodEnd(subscription) || undefined },
  );
  return updated;
}

// cancelledBy: { by: 'donor' | 'staff', userId, name }
async function cancelGift(donation, cancelledBy) {
  assertMonthly(donation);
  if (donation.subscriptionStatus === 'cancelled') {
    throw createError(409, 'This monthly gift is already cancelled');
  }
  const stripe = stripeOrFail();
  try {
    await stripe.subscriptions.cancel(donation.stripeSubscriptionId);
  } catch (err) {
    // Already gone at Stripe: record the cancellation here too.
    if (err.code !== 'resource_missing') {
      console.error('Stripe subscription cancel failed:', err.message);
      throw createError(502, 'Stripe could not cancel the gift, please try again');
    }
  }
  const { donation: updated } = await applySubscriptionStatus({ _id: donation._id }, 'cancelled', {
    cancelledBy,
  });
  return updated;
}

// A Stripe customer portal session limited to updating the card, returning to `returnUrl`.
async function billingPortalUrl(customerId, returnUrl) {
  const stripe = stripeOrFail();
  if (!customerId) throw createError(409, 'There is no card on file for your account yet');
  const session = await callStripe(() =>
    stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
      flow_data: {
        type: 'payment_method_update',
        after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
      },
    }),
  );
  return session.url;
}

module.exports = { pauseGift, resumeGift, cancelGift, billingPortalUrl };
