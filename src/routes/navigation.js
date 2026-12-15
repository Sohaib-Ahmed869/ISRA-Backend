const { Router } = require('express');
const Navigation = require('../models/Navigation');
const { requirePermission } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { NAVIGATION_KEYS } = require('../config/constants');
const { hiddenPagePaths, withoutHidden, linkPath } = require('../services/navigation');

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

// Links to hidden (unpublished) pages are left out, so hiding a page takes it out of the
// menus too; the stored menu keeps them, and they come back when the page is published.
publicRouter.get('/:key', async (req, res) => {
  const [navigation, hidden] = await Promise.all([
    Navigation.findOne({ key: req.params.key }).lean(),
    hiddenPagePaths(),
  ]);
  const items = withoutHidden(navigation ? navigation.items : [], hidden);
  res.json({ navigation: { key: req.params.key, items } });
});

// Staff with the navigation permission: /api/admin/navigation/:key
const adminRouter = Router();
adminRouter.use(requirePermission('navigation'));
adminRouter.param('key', assertKey);

// The whole stored menu for the menu editor, hidden links included, each marked so the editor
// can say its page is hidden (the mark is not saved back: the update schema drops it).
function markHidden(items, hidden) {
  return (items ?? []).map((item) => ({
    ...item,
    hidden: hidden.has(linkPath(item.url)) || undefined,
    children: markHidden(item.children, hidden),
  }));
}

adminRouter.get('/:key', async (req, res) => {
  const [navigation, hidden] = await Promise.all([
    Navigation.findOne({ key: req.params.key }).lean(),
    hiddenPagePaths(),
  ]);
  const items = markHidden(navigation ? navigation.items : [], hidden);
  res.json({ navigation: { key: req.params.key, items } });
});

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
