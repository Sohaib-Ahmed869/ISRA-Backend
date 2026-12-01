const { Router } = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { signToken, requireAuth } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { loginLimiter } = require('../middleware/rateLimit');
const { createError } = require('../utils/httpError');

const router = Router();

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

function publicUser(user) {
  return { id: String(user._id), name: user.name, email: user.email, role: user.role };
}

router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  const ok = user ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!ok) throw createError(401, 'Invalid email or password');

  const token = signToken(user);
  user.lastLoginAt = new Date();
  await user.save();
  res.json({ token, user: publicUser(user) });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

module.exports = router;
