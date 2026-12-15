const { Router } = require('express');
const Fund = require('../models/Fund');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { revalidate, TAGS } = require('../services/revalidate');

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  slug: optionalText,
  description: optionalText,
  image: optionalText,
  active: z.boolean().optional(),
  order: z.number().int().optional(),
});

const SORT = { order: 1, name: 1 };

// Public: /api/funds (active funds, in display order)
const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  res.json({ items: serialize(await Fund.find({ active: true }).sort(SORT)) });
});

// Admin: /api/admin/funds
const adminRouter = crudRouter({
  Model: Fund,
  guard: requirePermission('funds'),
  name: 'fund',
  createSchema,
  slugFrom: 'name',
  searchFields: ['name'],
  filters: (query) => {
    if (query.active === 'true') return { active: true };
    if (query.active === 'false') return { active: false };
    return {};
  },
  sort: SORT,
  afterChange: () => revalidate({ tags: [TAGS.funds] }),
});

module.exports = { publicRouter, adminRouter };
