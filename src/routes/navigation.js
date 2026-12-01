const { Router } = require('express');
const Navigation = require('../models/Navigation');
const { requireAdmin } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { NAVIGATION_KEYS } = require('../config/constants');

// Missing or null text becomes '' so every stored item has the full shape.
const text = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value ?? '');

const navItem = z.object({
  label: z.string().trim().min(1, 'Every menu item needs a label'),
  url: text,
  get children() {
    return z
      .array(navItem)
      .nullish()
      .transform((value) => value ?? []);
  },
  image: text,
  cta: z
    .object({ label: text, url: text })
    .nullish()
    .transform((value) => value ?? { label: '', url: '' }),
  description: text,
});

const updateSchema = z.object({ items: z.array(navItem) });

function assertKey(req, res, next, key) {
  if (!NAVIGATION_KEYS.includes(key)) throw createError(404, 'Navigation not found');
  next();
}

// Public: /api/navigation/:key
const publicRouter = Router();
publicRouter.param('key', assertKey);

publicRouter.get('/:key', async (req, res) => {
  const navigation = await Navigation.findOne({ key: req.params.key }).lean();
  res.json({ navigation: { key: req.params.key, items: navigation ? navigation.items : [] } });
});

// Admin only: /api/admin/navigation/:key
const adminRouter = Router();
adminRouter.use(requireAdmin);
adminRouter.param('key', assertKey);

adminRouter.put('/:key', validate(updateSchema), async (req, res) => {
  const navigation = await Navigation.findOneAndUpdate(
    { key: req.params.key },
    { $set: { items: req.body.items } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  await revalidate({ tags: [TAGS.navigation] });
  res.json({ navigation: { key: navigation.key, items: navigation.items } });
});

module.exports = { publicRouter, adminRouter, navItem };
