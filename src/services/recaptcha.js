const { RECAPTCHA_VERIFY_URL } = require('../config/constants');
const { createError } = require('../utils/httpError');

// Verifies a reCAPTCHA token with Google. Skipped when RECAPTCHA_SECRET_KEY is unset.
async function verifyRecaptcha(token, ip) {
  const secret = process.env.RECAPTCHA_SECRET_KEY;
  if (!secret) return { skipped: true };
  if (!token) throw createError(400, 'Please complete the reCAPTCHA check');

  let result;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set('remoteip', ip);
    const res = await fetch(RECAPTCHA_VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(5000),
    });
    result = await res.json();
  } catch (err) {
    console.error('reCAPTCHA verification failed:', err.message);
    throw createError(503, 'Spam check is unavailable, please try again');
  }
  if (!result.success) throw createError(400, 'reCAPTCHA check failed, please try again');
  return { ok: true };
}

module.exports = { verifyRecaptcha };
