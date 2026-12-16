const { Router } = require('express');
const mongoose = require('mongoose');
const Page = require('../models/Page');
const PageRevision = require('../models/PageRevision');
const Course = require('../models/Course');
const { requirePermission, allow } = require('../middleware/auth');
const { validate, validateIdParam, objectId, seoSchema, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { slugify } = require('../services/slugify');
const { normalizePath } = require('../services/redirects');
const { revalidatePages, TAGS } = require('../services/revalidate');
const {
  buildFullPath,
  uniquePageSlug,
  loadParent,
  movePage,
  buildBreadcrumbs,
  publishPage,
  draftDiffers,
  replaceDraft,
  templateKind,
} = require('../services/pages');
const {
  PAGE_AREAS,
  PAGE_STATUSES,
  HEADER_STYLES,
  ADMIN_PAGE_SIZE,
} = require('../config/constants');

const router = Router();
router.param('id', validateIdParam);
router.param('rev', validateIdParam);

const puckData = z.record(z.string(), z.any());
const parentField = z.preprocess((value) => (value === '' ? null : value), objectId.nullable());

const createSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  slug: z.string().trim().optional(),
  parent: parentField.optional(),
  area: z.enum(PAGE_AREAS).optional(),
  draftData: puckData.optional(),
  seo: seoSchema,
  headerStyle: z.enum(HEADER_STYLES).optional(),
});
const updateSchema = createSchema.partial().extend({
  // When the editor opened (or last saved) the page. A later save by someone else is a conflict.
  baseUpdatedAt: z.string().optional(),
  // Save anyway, over a newer version.
  force: z.boolean().optional(),
});
const publishSchema = z.object({ label: z.string().trim().max(120).optional() });

const LIST_FIELDS = '-draftData -publishedData -searchText';

async function loadPage(id) {
  const page = await Page.findById(id);
  if (!page) throw createError(404, 'page not found');
  return page;
}

const TEMPLATE_NAMES = {
  course: 'every course page',
  event: 'every event page',
  article: 'every article page',
  publication: 'every publication page',
};

// A course drawn at this address hides the page there (ISRA-Frontend app/(site)/[[...slug]]).
async function coursesByPath() {
  const courses = await Course.find({ kind: 'university', status: 'published' })
    .select('title pagePath')
    .lean();
  return new Map(
    courses.map((course) => [course.pagePath, { id: String(course._id), title: course.title }]),
  );
}

// How a page relates to the records drawn with it: the layout of a record kind, or an address
// a course page has taken over.
function links(page, courses) {
  return {
    template: templateKind(page),
    shownByCourse: courses.get(page.fullPath) || null,
  };
}

// Full admin shape: draftData and publishedData included, search text left out.
async function adminPage(page) {
  const out = serialize(page);
  delete out.searchText;
  return { ...out, ...links(page, await coursesByPath()) };
}

function assertNotTemplate(page, action) {
  const kind = templateKind(page);
  if (kind) {
    throw createError(
      409,
      `This page is the layout of ${TEMPLATE_NAMES[kind]}, so it cannot be ${action}.`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------------------------

router.get('/by-path', async (req, res) => {
  const path = normalizePath(req.query.path || '/');
  const page = await Page.findOne({ fullPath: path, status: 'published' });
  if (!page) throw createError(404, 'Page not found');

  res.json({
    page: {
      id: String(page._id),
      title: page.title,
      slug: page.slug,
      fullPath: page.fullPath,
      area: page.area,
      headerStyle: page.headerStyle,
      data: page.publishedData || Page.emptyPuckData(),
      seo: serialize(page.seo),
      publishedAt: page.publishedAt,
      updatedAt: page.updatedAt,
      breadcrumbs: await buildBreadcrumbs(page),
    },
  });
});

// ---------------------------------------------------------------------------------------------
// Admin. The page list and tree also feed the link pickers of the menu editor and course
// screens; everything else needs the pages permission.
// ---------------------------------------------------------------------------------------------

router.use(requirePermission('pages', 'navigation', 'courses'));

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const { area, status, parent } = req.query;
  const filter = searchFilter(req.query.search, ['title', 'slug', 'fullPath']) || {};
  if (PAGE_AREAS.includes(area)) filter.area = area;
  if (PAGE_STATUSES.includes(status)) filter.status = status;
  if (parent === 'root' || parent === 'null') filter.parent = null;
  else if (parent) {
    if (!mongoose.isValidObjectId(parent)) throw createError(400, 'Invalid parent id');
    filter.parent = parent;
  }

  const [items, total, courses] = await Promise.all([
    Page.find(filter)
      .select(LIST_FIELDS)
      .populate('updatedBy', 'name')
      // ?sort=updated: the most recently saved first (the CMS dashboard); otherwise by address.
      .sort(req.query.sort === 'updated' ? { updatedAt: -1, _id: -1 } : { fullPath: 1 })
      .skip(paging.skip)
      .limit(paging.limit),
    Page.countDocuments(filter),
    coursesByPath(),
  ]);
  const rows = items.map((page) => ({ ...serialize(page), ...links(page, courses) }));
  res.json(paged(rows, total, paging));
});

router.get('/tree', async (req, res) => {
  const pages = await Page.find().select('title slug fullPath status parent').lean();
  const nodes = new Map(
    pages.map((page) => [
      String(page._id),
      {
        id: String(page._id),
        title: page.title,
        slug: page.slug,
        fullPath: page.fullPath,
        status: page.status,
        parent: page.parent ? String(page.parent) : null,
        children: [],
      },
    ]),
  );
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parent ? nodes.get(node.parent) : null;
    (parent ? parent.children : roots).push(node);
  }
  const byPath = (a, b) => a.fullPath.localeCompare(b.fullPath);
  for (const node of nodes.values()) node.children.sort(byPath);
  res.json({ items: roots.sort(byPath) });
});

router.get('/:id', allow('pages'), async (req, res) => {
  res.json({ page: await adminPage(await loadPage(req.params.id)) });
});

router.post('/', allow('pages'), validate(createSchema), async (req, res) => {
  const { slug, parent: parentId, ...fields } = req.body;
  const parent = await loadParent(parentId);
  const finalSlug = await uniquePageSlug(slug || fields.title, parent);
  const page = await Page.create({
    ...fields,
    slug: finalSlug,
    parent: parent ? parent._id : null,
    fullPath: buildFullPath(parent, finalSlug),
    updatedBy: req.user._id,
  });
  await revalidatePages([]);
  res.status(201).json({ page: await adminPage(page) });
});

// Saves the draft and page settings. Creates no revision; publishing is a separate call.
router.put('/:id', allow('pages'), validate(updateSchema), async (req, res) => {
  const page = await loadPage(req.params.id);
  const { slug, parent: parentId, baseUpdatedAt, force, ...fields } = req.body;

  // Two people (or two tabs) editing the same page: the later save must not silently undo the
  // earlier one. The editor sends when its copy was loaded; a newer copy is a conflict.
  const base = baseUpdatedAt ? new Date(baseUpdatedAt).getTime() : null;
  if (base !== null && !force && page.updatedAt.getTime() !== base) {
    await page.populate('updatedBy', 'name');
    throw createError(409, 'Someone saved this page after you opened it.', {
      conflict: {
        updatedAt: page.updatedAt,
        updatedBy: page.updatedBy ? page.updatedBy.name : null,
      },
    });
  }

  page.set(fields);
  if (fields.draftData) {
    page.markModified('draftData');
    page.draftChanged = draftDiffers(page);
  }
  page.updatedBy = req.user._id;

  const wantedSlug = slug !== undefined ? slugify(slug) : undefined;
  const moving =
    (wantedSlug && wantedSlug !== page.slug) ||
    (parentId !== undefined && String(parentId || '') !== String(page.parent || ''));
  if (moving) assertNotTemplate(page, 'moved');
  const moved = await movePage(page, { slug: wantedSlug || undefined, parentId });
  await page.save();

  const paths = moved.flatMap((move) => [move.from, move.to]);
  if (page.status === 'published') paths.push(page.fullPath);
  await revalidatePages(paths, moved.some((move) => move.published) ? [TAGS.redirects] : []);
  res.json({ page: await adminPage(page) });
});

router.delete('/:id', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  assertNotTemplate(page, 'deleted');
  if (await Page.exists({ parent: page._id })) {
    throw createError(409, 'This page has child pages. Move or delete them first.');
  }
  await page.deleteOne();
  await PageRevision.deleteMany({ page: page._id });
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ ok: true });
});

router.post('/:id/publish', allow('pages'), validate(publishSchema), async (req, res) => {
  const page = await loadPage(req.params.id);
  await publishPage(page, { user: req.user, label: req.body.label });
  // The menus show a page's links again once it is published (services/navigation.js).
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ page: await adminPage(page) });
});

router.post('/:id/unpublish', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  assertNotTemplate(page, 'hidden');
  page.status = 'draft';
  page.updatedBy = req.user._id;
  await page.save();
  // Hidden: off the site and out of the menus (services/navigation.js).
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ page: await adminPage(page) });
});

router.post('/:id/duplicate', allow('pages'), async (req, res) => {
  const source = await loadPage(req.params.id);
  const parent = await loadParent(source.parent);
  const slug = await uniquePageSlug(`${source.slug}-copy`, parent);
  const copy = await Page.create({
    title: `${source.title} (copy)`,
    slug,
    parent: source.parent,
    fullPath: buildFullPath(parent, slug),
    area: source.area,
    status: 'draft',
    draftData: source.draftData,
    seo: source.seo ? source.seo.toObject() : {},
    headerStyle: source.headerStyle,
    updatedBy: req.user._id,
  });
  await revalidatePages([]);
  res.status(201).json({ page: await adminPage(copy) });
});

router.get('/:id/revisions', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  const items = await PageRevision.find({ page: page._id })
    .select('-data')
    .populate('createdBy', 'name')
    .sort({ createdAt: -1, _id: -1 });
  // Revisions from before kinds existed are publish revisions.
  res.json({
    items: serialize(items).map((item) => ({ ...item, kind: item.kind || 'published' })),
  });
});

async function loadRevision(page, id) {
  const revision = await PageRevision.findOne({ _id: id, page: page._id });
  if (!revision) throw createError(404, 'revision not found');
  return revision;
}

// One revision with its data, to look at in the editor before restoring it.
router.get('/:id/revisions/:rev', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  const revision = await loadRevision(page, req.params.rev);
  await revision.populate('createdBy', 'name');
  const out = serialize(revision);
  res.json({ revision: { ...out, kind: out.kind || 'published' } });
});

// Copies the revision into draftData, keeping the draft it replaces as a backup revision.
// The live page changes only on the next publish.
router.post('/:id/revisions/:rev/restore', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  const revision = await loadRevision(page, req.params.rev);
  const when = revision.createdAt.toISOString().slice(0, 16).replace('T', ' ');
  await replaceDraft(page, revision.data, {
    user: req.user,
    label: `Draft before restoring ${revision.label || when}`,
  });
  res.json({ page: await adminPage(page) });
});

// Throws the draft away and starts again from the live page (the draft is kept as a backup).
router.post('/:id/revert', allow('pages'), async (req, res) => {
  const page = await loadPage(req.params.id);
  if (page.status !== 'published' || !page.publishedData) {
    throw createError(409, 'This page has no live version to go back to.');
  }
  await replaceDraft(page, page.publishedData, {
    user: req.user,
    label: 'Draft before going back to the live page',
  });
  res.json({ page: await adminPage(page) });
});

module.exports = router;
