const { Router } = require('express');
const Person = require('../models/Person');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { revalidate, TAGS } = require('../services/revalidate');
const { PERSON_GROUPS, MAX_PAGE_SIZE } = require('../config/constants');

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  role: optionalText,
  position: optionalText,
  group: z.enum(PERSON_GROUPS).optional(),
  photo: optionalText,
  shortBio: optionalText,
  bio: z.string().optional(),
  teaches: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  order: z.number().int().optional(),
});

const SORT = { order: 1, name: 1 };

function buildFilter(query) {
  const filter = {};
  if (PERSON_GROUPS.includes(query.group)) filter.group = query.group;
  const search = searchFilter(query.search, ['name', 'role', 'teaches']);
  if (search) Object.assign(filter, search);
  return filter;
}

// Public: /api/people. Not paged by the frontend, so the default page holds everyone.
const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, MAX_PAGE_SIZE);
  const filter = buildFilter(req.query);
  const [items, total] = await Promise.all([
    Person.find(filter).sort(SORT).skip(paging.skip).limit(paging.limit),
    Person.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

// Admin: /api/admin/people
const adminRouter = crudRouter({
  Model: Person,
  guard: requirePermission('people'),
  name: 'person',
  createSchema,
  filters: buildFilter,
  sort: SORT,
  afterChange: () => revalidate({ tags: [TAGS.people] }),
});

module.exports = { publicRouter, adminRouter };
