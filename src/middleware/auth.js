const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Donor = require('../models/Donor');
const { createError } = require('../utils/httpError');
const { JWT_EXPIRES_IN, DONOR_JWT_EXPIRES_IN, DONOR_TOKEN_TYPE } = require('../config/constants');

function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw createError(503, 'Login is not configured');
  return secret;
}

// Staff token for the CMS. It carries no `type`, so it can never pass requireDonor.
function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, jwtSecret(), {
    expiresIn: JWT_EXPIRES_IN,
  });
}

// Donor token for the donor portal. Same secret, marked with type "donor".
function signDonorToken(donor) {
  return jwt.sign({ sub: String(donor._id), type: DONOR_TOKEN_TYPE }, jwtSecret(), {
    expiresIn: DONOR_JWT_EXPIRES_IN,
  });
}

function readBearer(req) {
  const header = req.get('Authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw createError(401, 'Authentication required');
  try {
    return jwt.verify(token, jwtSecret());
  } catch (err) {
    if (err.status) throw err;
    throw createError(401, 'Invalid or expired token');
  }
}

async function requireAuth(req, res, next) {
  const payload = readBearer(req);
  // A donor token never passes a CMS route.
  if (payload.type === DONOR_TOKEN_TYPE) throw createError(401, 'Invalid or expired token');

  const user = await User.findById(payload.sub);
  if (!user) throw createError(401, 'Invalid or expired token');
  req.user = user;
  next();
}

// Donor portal routes. Only a donor token passes; staff tokens are refused.
async function requireDonor(req, res, next) {
  const payload = readBearer(req);
  if (payload.type !== DONOR_TOKEN_TYPE) throw createError(401, 'Invalid or expired token');

  const donor = await Donor.findById(payload.sub);
  if (!donor) throw createError(401, 'Invalid or expired token');
  // A token issued before the last password change or reset is no longer valid.
  if (donor.passwordChangedAt && payload.iat < Math.floor(donor.passwordChangedAt / 1000)) {
    throw createError(401, 'Invalid or expired token');
  }
  req.donor = donor;
  next();
}

// The signed in donor when a valid donor token is sent, otherwise null. Never throws: a missing
// or bad token must never block a guest donation.
async function optionalDonor(req) {
  const header = req.get('Authorization') || '';
  if (!header) return null;
  try {
    const payload = readBearer(req);
    if (payload.type !== DONOR_TOKEN_TYPE) return null;
    const donor = await Donor.findById(payload.sub);
    if (!donor) return null;
    if (donor.passwordChangedAt && payload.iat < Math.floor(donor.passwordChangedAt / 1000)) {
      return null;
    }
    return donor;
  } catch {
    return null;
  }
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

module.exports = {
  signToken,
  signDonorToken,
  requireAuth,
  requireAdmin,
  requireEditor,
  requireDonor,
  optionalDonor,
};
