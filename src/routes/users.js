const { Router } = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { requireAdmin } = require('../middleware/auth');
const { validate, validateIdParam, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { findRole, isSuperAdmin, currentKey } = require('../services/roles');
const {
  SUPER_ADMIN_ROLE,
  LEGACY_ROLES,
  BCRYPT_ROUNDS,
  MIN_PASSWORD_LENGTH,
  ADMIN_PAGE_SIZE,
} = require('../config/constants');

// Super admin only: nobody else can add users or give out roles.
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
  role: z.string().trim().min(1).optional(),
});

const updateSchema = createSchema.partial();
const revokeSchema = z.object({ reason: z.string().trim().max(200).optional() });

const isSelf = (req, user) => String(user._id) === String(req.user._id);

async function load(id) {
  const user = await User.findById(id);
  if (!user) throw createError(404, 'user not found');
  return user;
}

// The role must exist (built in or custom). Legacy keys are stored as the role that replaced them.
async function checkRole(key) {
  const role = await findRole(key);
  if (!role) throw createError(400, 'Choose a role that exists');
  return role.key;
}

// Someone must always be able to manage users: another super admin whose access is not revoked.
async function assertNotLastAdmin(user, action = 'removed or demoted') {
  if (!isSuperAdmin(user.role)) return;
  const otherAdmins = await User.countDocuments({
    role: SUPER_ADMIN_ROLE,
    revokedAt: null,
    _id: { $ne: user._id },
  });
  if (!otherAdmins) throw createError(409, `The last super admin cannot be ${action}`);
}

// Stored role keys that mean the role asked for (content-manager also finds legacy editors).
function roleFilter(key) {
  const wanted = currentKey(key);
  return {
    $in: [wanted, ...Object.keys(LEGACY_ROLES).filter((legacy) => LEGACY_ROLES[legacy] === wanted)],
  };
}

// Users leave with their role read as today's key and name.
async function withRoles(users) {
  const list = [].concat(users);
  const roles = new Map();
  for (const user of list) {
    const key = currentKey(user.role);
    if (!roles.has(key)) roles.set(key, await findRole(key));
  }
  const out = list.map((user) => {
    const role = roles.get(currentKey(user.role));
    return {
      ...serialize(user),
      role: currentKey(user.role),
      roleName: role ? role.name : 'No role',
      status: user.revokedAt ? 'revoked' : 'active',
    };
  });
  return Array.isArray(users) ? out : out[0];
}

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = searchFilter(req.query.search, ['name', 'email']) || {};
  if (req.query.role) filter.role = roleFilter(String(req.query.role));
  if (req.query.status === 'revoked') filter.revokedAt = { $ne: null };
  if (req.query.status === 'active') filter.revokedAt = null;
  const [items, total] = await Promise.all([
    User.find(filter)
      .populate('revokedBy', 'name')
      .sort({ name: 1 })
      .skip(paging.skip)
      .limit(paging.limit),
    User.countDocuments(filter),
  ]);
  res.json(paged(await withRoles(items), total, paging));
});

router.get('/:id', async (req, res) => {
  const user = await load(req.params.id);
  await user.populate('revokedBy', 'name');
  res.json({ user: await withRoles(user) });
});

router.post('/', validate(createSchema), async (req, res) => {
  const { password: plain, ...rest } = req.body;
  rest.role = await checkRole(rest.role || 'content-manager');
  const user = await User.create({
    ...rest,
    passwordHash: await bcrypt.hash(plain, BCRYPT_ROUNDS),
  });
  res.status(201).json({ user: await withRoles(user) });
});

router.put('/:id', validate(updateSchema), async (req, res) => {
  const user = await load(req.params.id);
  const { password: plain, ...rest } = req.body;
  if (rest.role) {
    rest.role = await checkRole(rest.role);
    if (rest.role !== SUPER_ADMIN_ROLE) await assertNotLastAdmin(user);
  }
  user.set(rest);
  if (plain) {
    user.passwordHash = await bcrypt.hash(plain, BCRYPT_ROUNDS);
    // A password set for someone else signs them out everywhere; your own session stays.
    if (!isSelf(req, user)) user.passwordChangedAt = new Date();
  }
  await user.save();
  res.json({ user: await withRoles(user) });
});

// Takes away CMS access without deleting the account: sign in is refused and every open
// session ends on its next request. Restoring gives it back.
router.post('/:id/revoke', validate(revokeSchema), async (req, res) => {
  const user = await load(req.params.id);
  if (isSelf(req, user)) throw createError(409, 'You cannot revoke your own access');
  if (user.revokedAt) throw createError(409, 'This account is already revoked');
  await assertNotLastAdmin(user, 'revoked');
  user.revokedAt = new Date();
  user.revokedBy = req.user._id;
  user.revokeReason = req.body.reason || '';
  await user.save();
  await user.populate('revokedBy', 'name');
  res.json({ user: await withRoles(user) });
});

router.post('/:id/restore', async (req, res) => {
  const user = await load(req.params.id);
  user.revokedAt = null;
  user.revokedBy = null;
  user.revokeReason = '';
  await user.save();
  res.json({ user: await withRoles(user) });
});

router.delete('/:id', async (req, res) => {
  const user = await load(req.params.id);
  if (isSelf(req, user)) throw createError(409, 'You cannot delete your own account');
  await assertNotLastAdmin(user);
  await user.deleteOne();
  res.json({ ok: true });
});

module.exports = router;
