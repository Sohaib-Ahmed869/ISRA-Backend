const { Router } = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { signToken, requireAuth } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { loginLimiter } = require('../middleware/rateLimit');
const { createError } = require('../utils/httpError');
const { findRole, currentKey, isSuperAdmin } = require('../services/roles');

const router = Router();

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

// The signed in user with what their role opens. The CMS uses it to show only those screens;
// the API checks every request on its own (middleware/auth.js).
async function publicUser(user) {
  const role = await findRole(user.role);
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: currentKey(user.role),
    roleName: role ? role.name : 'No role',
    superAdmin: isSuperAdmin(user.role),
    permissions: role ? role.permissions : [],
  };
}

router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  const ok = user ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!ok) throw createError(401, 'Invalid email or password');
  // Said only after a correct password, so it tells nothing to someone guessing.
  if (user.revokedAt) {
    throw createError(403, 'This account no longer has access to the CMS. Ask a super admin.');
  }

  const token = signToken(user);
  user.lastLoginAt = new Date();
  await user.save();
  res.json({ token, user: await publicUser(user) });
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ user: await publicUser(req.user) });
});

module.exports = router;
