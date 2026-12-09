const { Router } = require('express');
const mongoose = require('mongoose');
const Page = require('../models/Page');
const PageRevision = require('../models/PageRevision');
const { requireEditor } = require('../middleware/auth');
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
const updateSchema = createSchema.partial();
const publishSchema = z.object({ label: z.string().trim().max(120).optional() });

const LIST_FIELDS = '-draftData -publishedData -searchText';

async function loadPage(id) {
  const page = await Page.findById(id);
  if (!page) throw createError(404, 'page not found');
  return page;
}

// Full admin shape: draftData and publishedData included, search text left out.
function adminPage(page) {
  const out = serialize(page);
  delete out.searchText;
  return out;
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
// Admin (editor or admin)
// ---------------------------------------------------------------------------------------------

router.use(requireEditor);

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

  const [items, total] = await Promise.all([
    Page.find(filter)
      .select(LIST_FIELDS)
      .populate('updatedBy', 'name')
      .sort({ fullPath: 1 })
      .skip(paging.skip)
      .limit(paging.limit),
    Page.countDocuments(filter),
  ]);
  res.json(paged(serialize(items), total, paging));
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

router.get('/:id', async (req, res) => {
  res.json({ page: adminPage(await loadPage(req.params.id)) });
});

router.post('/', validate(createSchema), async (req, res) => {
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
  res.status(201).json({ page: adminPage(page) });
});

// Saves the draft and page settings. Creates no revision; publishing is a separate call.
router.put('/:id', validate(updateSchema), async (req, res) => {
  const page = await loadPage(req.params.id);
  const { slug, parent: parentId, ...fields } = req.body;

  page.set(fields);
  if (fields.draftData) page.markModified('draftData');
  page.updatedBy = req.user._id;

  const wantedSlug = slug !== undefined ? slugify(slug) : undefined;
  const moved = await movePage(page, { slug: wantedSlug || undefined, parentId });
  await page.save();

  const paths = moved.flatMap((move) => [move.from, move.to]);
  if (page.status === 'published') paths.push(page.fullPath);
  await revalidatePages(paths, moved.some((move) => move.published) ? [TAGS.redirects] : []);
  res.json({ page: adminPage(page) });
});

router.delete('/:id', async (req, res) => {
  const page = await loadPage(req.params.id);
  if (await Page.exists({ parent: page._id })) {
    throw createError(409, 'This page has child pages. Move or delete them first.');
  }
  await page.deleteOne();
  await PageRevision.deleteMany({ page: page._id });
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ ok: true });
});

router.post('/:id/publish', validate(publishSchema), async (req, res) => {
  const page = await loadPage(req.params.id);
  await publishPage(page, { user: req.user, label: req.body.label });
  // The menus show a page's links again once it is published (services/navigation.js).
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ page: adminPage(page) });
});

router.post('/:id/unpublish', async (req, res) => {
  const page = await loadPage(req.params.id);
  page.status = 'draft';
  page.updatedBy = req.user._id;
  await page.save();
  // Hidden: off the site and out of the menus (services/navigation.js).
  await revalidatePages([page.fullPath], [TAGS.navigation]);
  res.json({ page: adminPage(page) });
});

router.post('/:id/duplicate', async (req, res) => {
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
  res.status(201).json({ page: adminPage(copy) });
});

router.get('/:id/revisions', async (req, res) => {
  const page = await loadPage(req.params.id);
  const items = await PageRevision.find({ page: page._id })
    .select('-data')
    .populate('createdBy', 'name')
    .sort({ createdAt: -1, _id: -1 });
  res.json({ items: serialize(items) });
});

// Copies the revision into draftData. The live page changes only on the next publish.
router.post('/:id/revisions/:rev/restore', async (req, res) => {
  const page = await loadPage(req.params.id);
  const revision = await PageRevision.findOne({ _id: req.params.rev, page: page._id });
  if (!revision) throw createError(404, 'revision not found');
  page.draftData = revision.data;
  page.markModified('draftData');
  page.updatedBy = req.user._id;
  await page.save();
  res.json({ page: adminPage(page) });
});

module.exports = router;
