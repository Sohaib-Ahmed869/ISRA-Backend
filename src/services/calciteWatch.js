const {
  CALCITE_WATCH_EVENT_URL,
  CALCITE_WATCH_PROJECT,
  CALCITE_WATCH_TIMEOUT_MS,
} = require('../config/constants');

const TYPES = ['payment_ok', 'payment_failed', 'webhook_failed'];
// A short code such as a Stripe event type or error code. Anything else is dropped, so a name,
// email, amount or message can never leave by accident.
const REASON = /^[a-z0-9_.-]{1,64}$/i;

// Tells Calcite Watch (the team's uptime monitor) how a payment went. Fire and forget: never
// awaited, never throws, never slows down or breaks checkout. A no-op when CALCITE_WATCH_TOKEN
// is unset. Sends only the event type and a short code, never donor or payment details.
function reportPaymentEvent(type, reason) {
  const token = process.env.CALCITE_WATCH_TOKEN;
  if (!token || !TYPES.includes(type)) return;
  try {
    fetch(CALCITE_WATCH_EVENT_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        project: CALCITE_WATCH_PROJECT,
        type,
        provider: 'stripe',
        reason: typeof reason === 'string' && REASON.test(reason) ? reason : undefined,
      }),
      signal: AbortSignal.timeout(CALCITE_WATCH_TIMEOUT_MS),
    }).catch(() => {});
  } catch {
    // Monitoring must never break a payment.
  }
}

module.exports = { reportPaymentEvent };
