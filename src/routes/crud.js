const { Router } = require('express');
const { requireAdmin } = require('../middleware/auth');
const { validate, validateIdParam } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { uniqueSlug, slugify } = require('../services/slugify');
const { ADMIN_PAGE_SIZE } = require('../config/constants');

// Admin CRUD router shared by the simple record types (events, articles, courses, people, ...).
//
//   Model, name          mongoose model and the response wrapper key ({ event }, { fund }, ...)
//   createSchema         zod schema for POST; PUT uses updateSchema or createSchema.partial()
//   guard                auth middleware, usually requirePermission('<area>'); the super admin
//                        only when left out
//   searchFields         fields matched by ?search=
//   filters(query)       extra mongo filter built from the query string
//   sort, populate       list ordering and populated refs
//   slugField/slugFrom   slug is generated from body[slugFrom] and kept unique in the collection
//   prepare(body, doc)   last chance to adjust the validated body (may throw)
//   beforeDelete(doc, req)      may throw to refuse a delete (a record still in use)
//   afterChange(doc, previous)  called after create/update/delete, usually to revalidate
function crudRouter({
  Model,
  name,
  createSchema,
  updateSchema = createSchema.partial(),
  guard = requireAdmin,
  searchFields = [],
  filters = () => ({}),
  sort = { createdAt: -1 },
  populate = null,
  slugField = 'slug',
  slugFrom = null,
  prepare = null,
  afterChange = null,
  beforeDelete = null,
  afterDelete = null,
  extend = null,
}) {
  const router = Router();
  router.use(guard);
  router.param('id', validateIdParam);
  // Extra routes that must come before /:id (for example /options).
  if (extend) extend(router);

  const withPopulate = (query) => (populate ? query.populate(populate) : query);

  async function load(id) {
    const doc = await withPopulate(Model.findById(id));
    if (!doc) throw createError(404, `${name} not found`);
    return doc;
  }

  async function applySlug(body, doc) {
    if (!slugFrom) return;
    if (!doc) {
      body[slugField] = await uniqueSlug(Model, body[slugField] || body[slugFrom], {
        field: slugField,
      });
    } else if (body[slugField] !== undefined) {
      const wanted = slugify(body[slugField]);
      if (!wanted || wanted === doc[slugField]) delete body[slugField];
      else {
        body[slugField] = await uniqueSlug(Model, wanted, {
          field: slugField,
          excludeId: doc._id,
        });
      }
    }
  }

  router.get('/', async (req, res) => {
    const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
    const filter = { ...(await filters(req.query)) };
    const search = searchFields.length ? searchFilter(req.query.search, searchFields) : null;
    if (search) Object.assign(filter, search);

    const [items, total] = await Promise.all([
      withPopulate(Model.find(filter).sort(sort).skip(paging.skip).limit(paging.limit)),
      Model.countDocuments(filter),
    ]);
    res.json(paged(serialize(items), total, paging));
  });

  router.get('/:id', async (req, res) => {
    res.json({ [name]: serialize(await load(req.params.id)) });
  });

  router.post('/', validate(createSchema), async (req, res) => {
    const body = req.body;
    if (prepare) await prepare(body, null, req);
    await applySlug(body, null);
    const created = await Model.create(body);
    const doc = await load(created._id);
    if (afterChange) await afterChange(doc, null);
    res.status(201).json({ [name]: serialize(doc) });
  });

  router.put('/:id', validate(updateSchema), async (req, res) => {
    const existing = await load(req.params.id);
    const previous = existing.toObject();
    const body = req.body;
    if (prepare) await prepare(body, existing, req);
    await applySlug(body, existing);
    existing.set(body);
    await existing.save();
    const doc = await load(existing._id);
    if (afterChange) await afterChange(doc, previous);
    res.json({ [name]: serialize(doc) });
  });

  router.delete('/:id', async (req, res) => {
    const doc = await load(req.params.id);
    if (beforeDelete) await beforeDelete(doc, req);
    const previous = doc.toObject();
    await doc.deleteOne();
    if (afterDelete) await afterDelete(previous, req);
    if (afterChange) await afterChange(null, previous);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { crudRouter };
