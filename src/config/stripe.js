const Stripe = require('stripe');
const { STRIPE_TEST_KEY_PREFIX } = require('./constants');

let client = null;
let clientKey = null;
let override = null;

// Returns the Stripe client, or null when STRIPE_SECRET_KEY is not set.
function getStripe() {
  if (override) return override;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!client || clientKey !== key) {
    client = new Stripe(key);
    clientKey = key;
  }
  return client;
}

// Tests inject a stubbed client here; pass null to go back to the real one.
function setStripeClient(fake) {
  override = fake;
}

// The admin shows a "Test mode" badge while the key is a test key (or no key is set yet).
function isTestMode() {
  const key = process.env.STRIPE_SECRET_KEY;
  return !key || key.startsWith(STRIPE_TEST_KEY_PREFIX);
}

module.exports = { getStripe, setStripeClient, isTestMode };
