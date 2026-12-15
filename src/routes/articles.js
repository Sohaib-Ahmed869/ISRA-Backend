const { Router } = require('express');
const Article = require('../models/Article');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { optionalText, seoSchema, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter, escapeRegex } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { articlePath, publishedArticleFilter } = require('../services/sitemap');
const { ARTICLE_TYPES, PUBLIC_PAGE_SIZE } = require('../config/constants');

const createSchema = z.object({
  type: z.enum(ARTICLE_TYPES).optional(),
  title: z.string().trim().min(1, 'Title is required'),
  slug: optionalText,
  excerpt: optionalText,
  body: z.string().optional(),
  authors: z.array(z.string().trim()).optional(),
  cover: optionalText,
  pdf: optionalText,
  kind: z.string().trim().max(80).optional(),
  pages: z
    .preprocess((value) => (value === '' ? null : value), z.coerce.number().int().min(0).nullable())
    .optional(),
  findings: z.array(z.string().trim().min(1).max(600)).max(12).optional(),
  whyAsked: z.string().trim().max(1200).optional(),
  whoStudied: z.string().trim().max(1200).optional(),
  limits: z.string().trim().max(1200).optional(),
  // null keeps the record unpublished; a future date schedules it.
  publishedAt: z
    .preprocess((value) => (value === '' ? null : value), z.coerce.date().nullable())
    .optional(),
  categories: z.array(z.string().trim()).optional(),
  featured: z.boolean().optional(),
  seo: seoSchema,
});

function buildFilter(query) {
  const filter = {};
  // ?type=publication or ?type=publication,journal
  const types = String(query.type || '')
    .split(',')
    .filter((type) => ARTICLE_TYPES.includes(type));
  if (types.length) filter.type = { $in: types };
  if (query.category) {
    filter.categories = new RegExp(`^${escapeRegex(String(query.category).trim())}$`, 'i');
  }
  if (query.featured === 'true') filter.featured = true;
  const search = searchFilter(query.search, ['title', 'excerpt', 'authors']);
  if (search) Object.assign(filter, search);
  return filter;
}

// ---------------------------------------------------------------------------------------------
// Public: /api/articles
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, PUBLIC_PAGE_SIZE);
  const filter = { ...buildFilter(req.query), ...publishedArticleFilter() };
  const [items, total] = await Promise.all([
    Article.find(filter)
      .select('-body')
      .sort({ publishedAt: -1, _id: 1 })
      .skip(paging.skip)
      .limit(paging.limit),
    Article.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

publicRouter.get('/:slug', async (req, res) => {
  const article = await Article.findOne({
    slug: String(req.params.slug).toLowerCase(),
    ...publishedArticleFilter(),
  });
  if (!article) throw createError(404, 'Article not found');
  res.json({ article: serialize(article) });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/articles
// ---------------------------------------------------------------------------------------------

const adminRouter = crudRouter({
  Model: Article,
  guard: requirePermission('articles'),
  name: 'article',
  createSchema,
  slugFrom: 'title',
  filters: buildFilter,
  sort: { publishedAt: -1, createdAt: -1 },
  afterChange: (doc, previous) =>
    revalidate({
      tags: [TAGS.articles],
      paths: [doc, previous].filter(Boolean).map(articlePath),
    }),
});

module.exports = { publicRouter, adminRouter };
