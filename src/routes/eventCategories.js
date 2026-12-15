const { Router } = require('express');
const Event = require('../models/Event');
const EventCategory = require('../models/EventCategory');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { revalidate, TAGS } = require('../services/revalidate');

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  slug: optionalText,
  order: z.number().int().optional(),
});

const SORT = { order: 1, name: 1 };

// Public: /api/event-categories
const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  res.json({ items: serialize(await EventCategory.find().sort(SORT)) });
});

// Admin: /api/admin/event-categories
const adminRouter = crudRouter({
  Model: EventCategory,
  guard: requirePermission('events'),
  name: 'category',
  createSchema,
  slugFrom: 'name',
  searchFields: ['name'],
  sort: SORT,
  // Events that used a deleted category simply lose it.
  afterDelete: (previous) =>
    Event.updateMany({ category: previous._id }, { $set: { category: null } }),
  afterChange: () => revalidate({ tags: [TAGS.events] }),
});

module.exports = { publicRouter, adminRouter };
