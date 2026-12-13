const { Router } = require('express');
const Page = require('../models/Page');
const Event = require('../models/Event');
const Article = require('../models/Article');
const Course = require('../models/Course');
const { escapeRegex } = require('../utils/paginate');
const { articlePath, publishedArticleFilter } = require('../services/sitemap');
const {
  PUBLIC_PATHS,
  SEARCH_MIN_LENGTH,
  SEARCH_PER_TYPE,
  SEARCH_SUMMARY_LENGTH,
} = require('../config/constants');

const router = Router();

function shorten(text) {
  const clean = String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > SEARCH_SUMMARY_LENGTH
    ? `${clean.slice(0, SEARCH_SUMMARY_LENGTH).trimEnd()}...`
    : clean;
}

// Text index first (ranked, whole words). If it finds nothing, fall back to a "contains" match
// so partial words such as "arab" still find "Arabic".
async function find(Model, q, { base, regexFields, select }) {
  const ranked = await Model.find({ ...base, $text: { $search: q } })
    .select({ ...select, score: { $meta: 'textScore' } })
    .sort({ score: { $meta: 'textScore' } })
    .limit(SEARCH_PER_TYPE)
    .lean();
  if (ranked.length) return ranked;

  const regex = new RegExp(escapeRegex(q), 'i');
  return Model.find({ ...base, $or: regexFields.map((field) => ({ [field]: regex })) })
    .select(select)
    .limit(SEARCH_PER_TYPE)
    .lean();
}

router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < SEARCH_MIN_LENGTH) return res.json({ items: [], total: 0 });

  const [pages, events, articles, courses] = await Promise.all([
    find(Page, q, {
      base: { status: 'published', 'seo.noindex': { $ne: true } },
      regexFields: ['title', 'searchText'],
      select: { title: 1, fullPath: 1, 'seo.metaDescription': 1, searchText: 1 },
    }),
    find(Event, q, {
      base: { status: 'published' },
      regexFields: ['title', 'summary'],
      select: { title: 1, slug: 1, summary: 1 },
    }),
    find(Article, q, {
      base: publishedArticleFilter(),
      regexFields: ['title', 'excerpt'],
      select: { title: 1, slug: 1, type: 1, excerpt: 1 },
    }),
    find(Course, q, {
      base: { status: 'published' },
      regexFields: ['title', 'summary', 'discipline'],
      select: { title: 1, slug: 1, summary: 1, pagePath: 1 },
    }),
  ]);

  const items = [
    ...pages.map((page) => ({
      type: 'page',
      title: page.title,
      path: page.fullPath,
      summary: shorten(page.seo?.metaDescription || page.searchText),
    })),
    ...events.map((event) => ({
      type: 'event',
      title: event.title,
      path: PUBLIC_PATHS.event(event.slug),
      summary: shorten(event.summary),
    })),
    ...articles.map((article) => ({
      type: 'article',
      title: article.title,
      path: articlePath(article),
      summary: shorten(article.excerpt),
    })),
    ...courses.map((course) => ({
      type: 'course',
      title: course.title,
      path: course.pagePath || '',
      summary: shorten(course.summary),
    })),
  ];
  res.json({ items, total: items.length });
});

module.exports = router;
