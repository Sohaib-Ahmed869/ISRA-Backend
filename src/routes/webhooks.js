const express = require('express');
const { getStripe } = require('../config/stripe');
const { createError } = require('../utils/httpError');
const {
  recordPaidSession,
  recordFailedSession,
  recordRenewal,
  recordPaymentFailed,
  recordSubscriptionUpdated,
  recordSubscriptionCancelled,
  recordRefund,
} = require('../services/donations');

// Mounted in app.js BEFORE express.json(): the signature check needs the raw body.
const router = express.Router();

router.post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) throw createError(503, 'Stripe webhooks are not configured');

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), secret);
  } catch (err) {
    throw createError(400, `Webhook signature check failed: ${err.message}`);
  }

  const object = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      await recordPaidSession(object);
      break;
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_failed':
      await recordFailedSession(object);
      break;
    case 'invoice.paid':
      await recordRenewal(object);
      break;
    case 'invoice.payment_failed':
      // Stripe retries the charge and emails the donor; the monthly gift shows as past due.
      await recordPaymentFailed(object);
      break;
    case 'customer.subscription.updated':
      await recordSubscriptionUpdated(object);
      break;
    case 'customer.subscription.deleted':
      await recordSubscriptionCancelled(object);
      break;
    case 'charge.refunded':
      await recordRefund(object);
      break;
    default:
      break;
  }

  res.json({ received: true });
});

module.exports = router;
