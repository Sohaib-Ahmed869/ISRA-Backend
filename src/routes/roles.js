const { Router } = require('express');
const Role = require('../models/Role');
const User = require('../models/User');
const { requireAdmin } = require('../middleware/auth');
const { validate, validateIdParam, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { createError } = require('../utils/httpError');
const { slugify, firstFreeSlug } = require('../services/slugify');
const { listRoles, builtIn, currentKey } = require('../services/roles');
const { PERMISSIONS, LEGACY_ROLES } = require('../config/constants');

// Super admin only: the roles a CMS user can hold. Built-in roles are read only; custom roles
// are made, changed and removed here.
const router = Router();
router.use(requireAdmin);
router.param('id', validateIdParam);

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(60),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.enum(PERMISSIONS)).min(1, 'Choose at least one area'),
});
const updateSchema = createSchema.partial();

// Stored user role keys that mean this role (the legacy 'editor' counts as content manager).
function storedKeys(key) {
  return [key, ...Object.keys(LEGACY_ROLES).filter((legacy) => LEGACY_ROLES[legacy] === key)];
}

async function withUserCounts(roles) {
  const counts = await User.aggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
  const byKey = {};
  for (const entry of counts) {
    const key = currentKey(entry._id);
    byKey[key] = (byKey[key] || 0) + entry.n;
  }
  return roles.map((role) => ({ ...role, users: byKey[role.key] || 0 }));
}

const out = (role) => ({ ...serialize(role), builtIn: false });

async function load(id) {
  const role = await Role.findById(id);
  if (!role) throw createError(404, 'role not found');
  return role;
}

router.get('/', async (req, res) => {
  res.json({ items: await withUserCounts(await listRoles()), permissions: PERMISSIONS });
});

router.post('/', validate(createSchema), async (req, res) => {
  const base = slugify(req.body.name) || 'role';
  const key = await firstFreeSlug(base, async (candidate) =>
    builtIn.has(candidate) || LEGACY_ROLES[candidate] ? true : Role.exists({ key: candidate }),
  );
  const permissions = [...new Set(req.body.permissions)];
  const role = await Role.create({ ...req.body, key, permissions });
  res.status(201).json({ role: out(role) });
});

router.put('/:id', validate(updateSchema), async (req, res) => {
  const role = await load(req.params.id);
  const { permissions, ...rest } = req.body;
  role.set(rest);
  if (permissions) role.permissions = [...new Set(permissions)];
  await role.save();
  res.json({ role: out(role) });
});

router.delete('/:id', async (req, res) => {
  const role = await load(req.params.id);
  const users = await User.countDocuments({ role: { $in: storedKeys(role.key) } });
  if (users) {
    throw createError(
      409,
      `${users} ${users === 1 ? 'user has' : 'users have'} this role. Give them another role first.`,
    );
  }
  await role.deleteOne();
  res.json({ ok: true });
});

module.exports = router;
