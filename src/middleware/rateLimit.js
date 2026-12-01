const { rateLimit } = require('express-rate-limit');
const { RATE_LIMITS } = require('../config/constants');

function limiter({ windowMs, limit }, options = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // Rate limit errors use the same { error } shape as every other error.
    handler: (req, res) => {
      res.status(429).json({ error: 'Too many requests, please try again later' });
    },
    ...options,
  });
}

module.exports = {
  // Only failed logins count, so a working admin is never locked out.
  loginLimiter: limiter(RATE_LIMITS.login, { skipSuccessfulRequests: true }),
  formSubmitLimiter: limiter(RATE_LIMITS.formSubmit),
  donationCheckoutLimiter: limiter(RATE_LIMITS.donationCheckout),
};
