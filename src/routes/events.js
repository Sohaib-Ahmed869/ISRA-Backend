const { Router } = require('express');
const mongoose = require('mongoose');
const Event = require('../models/Event');
const EventCategory = require('../models/EventCategory');
const { crudRouter } = require('./crud');
const { requirePermission } = require('../middleware/auth');
const { objectId, optionalText, seoSchema, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { revalidate, TAGS } = require('../services/revalidate');
const { addPathRedirect } = require('../services/redirects');
const { replaceEventSlug } = require('../services/references');
const {
  EVENT_LOCATIONS,
  RECORD_STATUSES,
  PUBLIC_PAGE_SIZE,
  PUBLIC_PATHS,
} = require('../config/constants');

const DAY_MS = 24 * 60 * 60 * 1000;

const emptyToNull = (value) => (value === '' ? null : value);
const dateField = z.preprocess(emptyToNull, z.coerce.date().nullable());
// A short paragraph on the event page (a "Plan your visit" card, the line above the speakers).
const pageText = z.string().trim().max(600);

const createSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  slug: optionalText,
  summary: optionalText,
  body: z.string().optional(),
  startAt: z.coerce.date({ error: 'Start date is required' }),
  endAt: dateField.optional(),
  allDay: z.boolean().optional(),
  location: z.enum(EVENT_LOCATIONS).optional(),
  venue: optionalText,
  address: optionalText,
  category: z.preprocess(emptyToNull, objectId.nullable()).optional(),
  image: optionalText,
  gallery: z.array(z.string().trim()).optional(),
  audience: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  speakers: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  speakersIntro: pageText.optional(),
  speakerNotes: z.array(z.string().trim().max(300)).max(20).optional(),
  whenNote: z.string().trim().max(200).optional(),
  reminderOption: z.string().trim().max(200).optional(),
  cardLabel: z.string().trim().max(60).optional(),
  whoFor: pageText.optional(),
  howToTakePart: pageText.optional(),
  joiningIn: pageText.optional(),
  accessibility: pageText.optional(),
  registrationHeading: z.string().trim().max(120).optional(),
  registrationText: pageText.optional(),
  priceLabel: optionalText,
  registrationUrl: optionalText,
  featured: z.boolean().optional(),
  status: z.enum(RECORD_STATUSES).optional(),
  seo: seoSchema,
});

// An event is upcoming until it has ended. Without an end time, a timed event ends when it
// starts and an all day event stays upcoming for 24 hours.
function upcomingFilter(now = new Date()) {
  return {
    $or: [
      { endAt: { $gte: now } },
      { endAt: null, allDay: { $ne: true }, startAt: { $gte: now } },
      { endAt: null, allDay: true, startAt: { $gte: new Date(now.getTime() - DAY_MS) } },
    ],
  };
}

// ?month=2026-12 -> events that overlap that calendar month (UTC).
function monthFilter(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month));
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw createError(400, 'month must look like 2026-12');
  }
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  const end = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
  return {
    startAt: { $lt: end },
    $or: [{ endAt: { $gte: start } }, { endAt: null, startAt: { $gte: start } }],
  };
}

// Accepts a category id or slug. Returns null when nothing matches.
async function resolveCategory(value) {
  if (mongoose.isValidObjectId(value)) return value;
  const category = await EventCategory.findOne({ slug: String(value).toLowerCase() }).select('_id');
  return category ? category._id : null;
}

async function buildFilter(query, { publicOnly }) {
  const and = [];
  if (publicOnly) and.push({ status: 'published' });
  else if (RECORD_STATUSES.includes(query.status)) and.push({ status: query.status });

  if (query.when === 'upcoming') and.push(upcomingFilter());
  if (query.when === 'past') and.push({ $nor: [upcomingFilter()] });
  if (EVENT_LOCATIONS.includes(query.location)) and.push({ location: query.location });
  if (query.month) and.push(monthFilter(query.month));
  if (query.featured === 'true') and.push({ featured: true });
  if (query.category) {
    const category = await resolveCategory(query.category);
    // Unknown category: match nothing rather than everything.
    and.push({ category: category || new mongoose.Types.ObjectId() });
  }
  const search = searchFilter(query.search, ['title', 'summary', 'venue', 'speakers']);
  if (search) and.push(search);
  return and.length ? { $and: and } : {};
}

const sortFor = (query) => ({ startAt: query.when === 'past' ? -1 : 1, _id: 1 });

// ---------------------------------------------------------------------------------------------
// Public: /api/events
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, PUBLIC_PAGE_SIZE);
  const filter = await buildFilter(req.query, { publicOnly: true });
  const [items, total] = await Promise.all([
    Event.find(filter)
      .select('-body')
      .populate('category', 'name slug')
      .sort(sortFor(req.query))
      .skip(paging.skip)
      .limit(paging.limit),
    Event.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
});

publicRouter.get('/:slug', async (req, res) => {
  const event = await Event.findOne({
    slug: String(req.params.slug).toLowerCase(),
    status: 'published',
  }).populate('category', 'name slug');
  if (!event) throw createError(404, 'Event not found');
  res.json({ event: serialize(event) });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/events
// ---------------------------------------------------------------------------------------------

function eventPaths(...docs) {
  return docs.filter(Boolean).map((doc) => PUBLIC_PATHS.event(doc.slug));
}

const adminRouter = crudRouter({
  Model: Event,
  guard: requirePermission('events'),
  name: 'event',
  createSchema,
  slugFrom: 'title',
  populate: { path: 'category', select: 'name slug' },
  filters: (query) => buildFilter(query, { publicOnly: false }),
  sort: { startAt: -1, _id: 1 },
  prepare: async (body) => {
    if (body.category && !(await EventCategory.exists({ _id: body.category }))) {
      throw createError(400, 'Event category not found');
    }
  },
  afterChange: async (doc, previous) => {
    const paths = eventPaths(doc, previous);
    const tags = [TAGS.events];
    // A new address: the old link keeps working (301) and Featured event blocks follow it.
    if (doc && previous && doc.slug !== previous.slug) {
      if (previous.status === 'published') {
        await addPathRedirect(PUBLIC_PATHS.event(previous.slug), PUBLIC_PATHS.event(doc.slug));
        tags.push(TAGS.redirects);
      }
      paths.push(...(await replaceEventSlug(previous.slug, doc.slug)));
      tags.push(TAGS.pages);
    }
    await revalidate({ tags, paths });
  },
});

module.exports = { publicRouter, adminRouter };
