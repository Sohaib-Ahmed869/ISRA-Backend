const { Router } = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { requireAdmin } = require('../middleware/auth');
const { validate, validateIdParam, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const {
  ROLES,
  BCRYPT_ROUNDS,
  MIN_PASSWORD_LENGTH,
  ADMIN_PAGE_SIZE,
} = require('../config/constants');

// Admin only: editors cannot manage users.
const router = Router();
router.use(requireAdmin);
router.param('id', validateIdParam);

const password = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  email: z.email('Enter a valid email').trim().toLowerCase(),
  password,
  role: z.enum(ROLES).optional(),
});

const updateSchema = createSchema.partial();

async function load(id) {
  const user = await User.findById(id);
  if (!user) throw createError(404, 'user not found');
  return user;
}

async function assertNotLastAdmin(user) {
  if (user.role !== 'admin') return;
  const otherAdmins = await User.countDocuments({ role: 'admin', _id: { $ne: user._id } });
  if (!otherAdmins) throw createError(409, 'The last admin cannot be removed or demoted');
}

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = searchFilter(req.query.search, ['name', 'email']) || {};
  if (ROLES.includes(req.query.role)) filter.role = req.query.role;
  const [items, total] = await Promise.all([
    User.find(filter).sort({ name: 1 }).skip(paging.skip).limit(paging.limit),
    User.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

router.get('/:id', async (req, res) => {
  res.json({ user: serialize(await load(req.params.id)) });
});

router.post('/', validate(createSchema), async (req, res) => {
  const { password: plain, ...rest } = req.body;
  const user = await User.create({
    ...rest,
    passwordHash: await bcrypt.hash(plain, BCRYPT_ROUNDS),
  });
  res.status(201).json({ user: serialize(user) });
});

router.put('/:id', validate(updateSchema), async (req, res) => {
  const user = await load(req.params.id);
  const { password: plain, ...rest } = req.body;
  if (rest.role && rest.role !== 'admin') await assertNotLastAdmin(user);
  user.set(rest);
  if (plain) user.passwordHash = await bcrypt.hash(plain, BCRYPT_ROUNDS);
  await user.save();
  res.json({ user: serialize(user) });
});

router.delete('/:id', async (req, res) => {
  const user = await load(req.params.id);
  if (String(user._id) === String(req.user._id)) {
    throw createError(409, 'You cannot delete your own account');
  }
  await assertNotLastAdmin(user);
  await user.deleteOne();
  res.json({ ok: true });
});

module.exports = router;
