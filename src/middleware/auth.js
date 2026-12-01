const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { createError } = require('../utils/httpError');
const { JWT_EXPIRES_IN } = require('../config/constants');

function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw createError(503, 'Login is not configured');
  return secret;
}

function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, jwtSecret(), {
    expiresIn: JWT_EXPIRES_IN,
  });
}

async function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw createError(401, 'Authentication required');

  let payload;
  try {
    payload = jwt.verify(token, jwtSecret());
  } catch (err) {
    if (err.status) throw err;
    throw createError(401, 'Invalid or expired token');
  }

  const user = await User.findById(payload.sub);
  if (!user) throw createError(401, 'Invalid or expired token');
  req.user = user;
  next();
}

function requireRole(...roles) {
  return [
    requireAuth,
    (req, res, next) => {
      if (!roles.includes(req.user.role)) throw createError(403, 'You do not have permission');
      next();
    },
  ];
}

// Editors manage content; only admins manage users, settings, navigation and redirects.
const requireAdmin = requireRole('admin');
const requireEditor = requireRole('admin', 'editor');

module.exports = { signToken, requireAuth, requireAdmin, requireEditor };
