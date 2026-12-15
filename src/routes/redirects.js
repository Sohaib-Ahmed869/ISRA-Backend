const { Router } = require('express');
const Redirect = require('../models/Redirect');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { createError } = require('../utils/httpError');
const { normalizePath } = require('../services/redirects');
const { revalidate, TAGS } = require('../services/revalidate');
const { REDIRECT_STATUS_CODES } = require('../config/constants');

const isExternal = (value) => /^https?:\/\//i.test(value);

const createSchema = z.object({
  from: z.string().trim().min(1, 'From is required'),
  // A path on this site or a full URL.
  to: z.string().trim().min(1, 'To is required'),
  statusCode: z
    .union(
      REDIRECT_STATUS_CODES.map((code) => z.literal(code)),
      { error: 'Use 301 or 302' },
    )
    .optional(),
});

// Public: /api/redirects (the frontend middleware caches this list)
const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const redirects = await Redirect.find()
    .select('from to statusCode -_id')
    .sort({ from: 1 })
    .lean();
  res.json({ items: redirects });
});

// The frontend reports a served redirect so the admin can see which ones are still used.
publicRouter.post(
  '/hit',
  validate(z.object({ from: z.string().trim().min(1) })),
  async (req, res) => {
    await Redirect.updateOne({ from: normalizePath(req.body.from) }, { $inc: { hits: 1 } });
    res.json({ ok: true });
  },
);

// Admin only: /api/admin/redirects
const adminRouter = crudRouter({
  Model: Redirect,
  name: 'redirect',
  createSchema,
  guard: requirePermission('settings'),
  searchFields: ['from', 'to'],
  sort: { from: 1 },
  prepare: (body, existing) => {
    if (body.from !== undefined) body.from = normalizePath(body.from);
    if (body.to !== undefined && !isExternal(body.to)) body.to = normalizePath(body.to);
    const from = body.from ?? existing?.from;
    const to = body.to ?? existing?.to;
    if (from === to) throw createError(400, 'A redirect cannot point at itself');
  },
  afterChange: () => revalidate({ tags: [TAGS.redirects] }),
});

module.exports = { publicRouter, adminRouter };
