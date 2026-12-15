const { Router } = require('express');
const Course = require('../models/Course');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter, escapeRegex } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { addPathRedirect } = require('../services/redirects');
const { cleanHtml } = require('../services/richText');
const {
  COURSE_KINDS,
  COURSE_STATUSES,
  COURSE_PART_DESIGNS,
  MAX_PAGE_SIZE,
} = require('../config/constants');

const MAX_PARTS = 30;
const factSchema = z.object({ label: optionalText, value: optionalText });
const itemSchema = z.object({ title: optionalText, text: optionalText, image: optionalText });
const buttonSchema = z.object({ label: optionalText, url: optionalText });
const partSchema = z.object({
  design: z.enum(COURSE_PART_DESIGNS).optional(),
  heading: optionalText,
  text: optionalText,
  image: optionalText,
  caption: optionalText,
  items: z.array(itemSchema).max(MAX_PARTS).optional(),
  buttons: z.array(buttonSchema).max(MAX_PARTS).optional(),
});
const sectionSchema = z.object({
  title: optionalText,
  label: optionalText,
  heading: optionalText,
  intro: optionalText,
  image: optionalText,
  parts: z.array(partSchema).max(MAX_PARTS).optional(),
  body: optionalText,
});
const faqSchema = z.object({ question: optionalText, answer: optionalText });

const createSchema = z.object({
  kind: z.enum(COURSE_KINDS).optional(),
  status: z.enum(COURSE_STATUSES).optional(),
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
  hoverImage: optionalText,
  pagePath: optionalText,
  order: z.number().int().optional(),
  eyebrow: optionalText,
  intakeNote: optionalText,
  facts: z.array(factSchema).max(MAX_PARTS).optional(),
  sections: z.array(sectionSchema).max(MAX_PARTS).optional(),
  faqs: z.array(faqSchema).max(MAX_PARTS).optional(),
  closingHeading: optionalText,
  closingText: optionalText,
  closingImage: optionalText,
});

/** A part with its rich text cleaned and its empty list entries and buttons dropped. */
function preparePart(part) {
  return {
    design: part.design ?? 'text',
    heading: part.heading ?? '',
    text: cleanHtml(part.text),
    image: part.image ?? '',
    caption: part.caption ?? '',
    items: (part.items ?? [])
      .map((item) => ({
        title: item.title ?? '',
        text: cleanHtml(item.text),
        image: item.image ?? '',
      }))
      .filter((item) => item.title || item.text || item.image),
    buttons: (part.buttons ?? [])
      .map((button) => ({ label: button.label ?? '', url: button.url ?? '' }))
      .filter((button) => button.label),
  };
}

const partHasContent = (part) =>
  Boolean(part.heading || part.text || part.image || part.items.length || part.buttons.length);

function prepareSection(section) {
  return {
    title: section.title ?? '',
    label: section.label ?? '',
    heading: section.heading ?? '',
    intro: cleanHtml(section.intro),
    image: section.image ?? '',
    parts: (section.parts ?? []).map(preparePart).filter(partHasContent),
    body: cleanHtml(section.body),
  };
}

const sectionHasContent = (section) =>
  Boolean(section.title || section.heading || section.parts.length || section.body);

/**
 * Rich text is cleaned before it is stored (services/richText.js), and empty facts, sections
 * and questions are dropped, so the course page never shows a blank part.
 */
function prepare(body) {
  if (body.facts) body.facts = body.facts.filter((fact) => fact.label || fact.value);
  if (body.sections) {
    body.sections = body.sections.map(prepareSection).filter(sectionHasContent);
  }
  if (body.faqs) {
    body.faqs = body.faqs
      .map((faq) => ({ question: faq.question ?? '', answer: cleanHtml(faq.answer) }))
      .filter((faq) => faq.question);
  }
  if (body.pagePath !== undefined) {
    const path = String(body.pagePath).trim();
    body.pagePath = path ? `/${path.replace(/^\/+|\/+$/g, '')}` : '';
  }
}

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
  if (COURSE_STATUSES.includes(query.status)) filter.status = query.status;
  if (typeof query.path === 'string' && query.path.trim()) filter.pagePath = query.path.trim();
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
  // Drafts are never public.
  const filter = { ...buildFilter(req.query), status: 'published' };
  const [items, total] = await Promise.all([
    Course.find(filter).sort(SORT).skip(paging.skip).limit(paging.limit),
    Course.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

publicRouter.get('/:slug', async (req, res) => {
  const course = await Course.findOne({
    slug: String(req.params.slug).toLowerCase(),
    status: 'published',
  });
  if (!course) throw createError(404, 'Course not found');
  res.json({ course: serialize(course) });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/courses
// ---------------------------------------------------------------------------------------------

const adminRouter = crudRouter({
  Model: Course,
  guard: requirePermission('courses'),
  name: 'course',
  createSchema,
  slugFrom: 'title',
  filters: buildFilter,
  prepare,
  sort: SORT,
  afterChange: async (doc, previous) => {
    const tags = [TAGS.courses];
    // A published course that moved keeps its old link working (301).
    if (
      doc &&
      previous &&
      previous.status === 'published' &&
      previous.pagePath &&
      doc.pagePath &&
      doc.pagePath !== previous.pagePath
    ) {
      await addPathRedirect(previous.pagePath, doc.pagePath);
      tags.push(TAGS.redirects);
    }
    await revalidate({
      tags,
      paths: [doc, previous].filter(Boolean).map((course) => course.pagePath),
    });
  },
});

module.exports = { publicRouter, adminRouter };
