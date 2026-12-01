const { Router } = require('express');
const Course = require('../models/Course');
const { crudRouter } = require('./crud');
const { optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter, escapeRegex } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { COURSE_KINDS, MAX_PAGE_SIZE } = require('../config/constants');

const createSchema = z.object({
  kind: z.enum(COURSE_KINDS).optional(),
  title: z.string().trim().min(1, 'Title is required'),
  slug: optionalText,
  level: optionalText,
  discipline: optionalText,
  studyMode: optionalText,
  location: optionalText,
  audience: optionalText,
  duration: optionalText,
  summary: optionalText,
  image: optionalText,
  pagePath: optionalText,
  order: z.number().int().optional(),
});

const SORT = { order: 1, title: 1 };

// Query param -> model field. Values match the whole field, ignoring case.
const TEXT_FILTERS = {
  level: 'level',
  mode: 'studyMode',
  location: 'location',
  discipline: 'discipline',
  audience: 'audience',
};

function buildFilter(query) {
  const filter = {};
  if (COURSE_KINDS.includes(query.kind)) filter.kind = query.kind;
  for (const [param, field] of Object.entries(TEXT_FILTERS)) {
    const value = typeof query[param] === 'string' ? query[param].trim() : '';
    if (value) filter[field] = new RegExp(`^${escapeRegex(value)}$`, 'i');
  }
  const search = searchFilter(query.search, ['title', 'summary', 'discipline']);
  if (search) Object.assign(filter, search);
  return filter;
}

// ---------------------------------------------------------------------------------------------
// Public: /api/courses. Not paged by the frontend, so the default page holds every course.
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, MAX_PAGE_SIZE);
  const filter = buildFilter(req.query);
  const [items, total] = await Promise.all([
    Course.find(filter).sort(SORT).skip(paging.skip).limit(paging.limit),
    Course.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

publicRouter.get('/:slug', async (req, res) => {
  const course = await Course.findOne({ slug: String(req.params.slug).toLowerCase() });
  if (!course) throw createError(404, 'Course not found');
  res.json({ course: serialize(course) });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/courses
// ---------------------------------------------------------------------------------------------

const adminRouter = crudRouter({
  Model: Course,
  name: 'course',
  createSchema,
  slugFrom: 'title',
  filters: buildFilter,
  sort: SORT,
  afterChange: (doc, previous) =>
    revalidate({
      tags: [TAGS.courses],
      paths: [doc, previous].filter(Boolean).map((course) => course.pagePath),
    }),
});

module.exports = { publicRouter, adminRouter };
