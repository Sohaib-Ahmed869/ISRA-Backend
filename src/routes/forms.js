const { Router } = require('express');
const mongoose = require('mongoose');
const Form = require('../models/Form');
const FormSubmission = require('../models/FormSubmission');
const { crudRouter } = require('./crud');
const { requirePermission, allow } = require('../middleware/auth');
const { validate, validateIdParam, optionalText, z } = require('../middleware/validate');
const { formSubmitLimiter } = require('../middleware/rateLimit');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { sendCsv } = require('../utils/csv');
const { createError } = require('../utils/httpError');
const { slugify } = require('../services/slugify');
const { verifyRecaptcha } = require('../services/recaptcha');
const { sendFormNotification, sendFormConfirmation } = require('../services/mailer');
const { revalidate, revalidatePages, TAGS } = require('../services/revalidate');
const { pagesUsingForm } = require('../services/references');
const {
  FORM_FIELD_TYPES,
  FORM_FIELD_WIDTHS,
  FORM_GROUPS,
  ADMIN_PAGE_SIZE,
} = require('../config/constants');

const MAX_VALUE_LENGTH = 5000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fieldSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Field names use letters, numbers and underscores'),
  label: optionalText,
  type: z.enum(FORM_FIELD_TYPES).optional(),
  required: z.boolean().optional(),
  options: z.array(z.string().trim()).optional(),
  placeholder: optionalText,
  width: z.enum(FORM_FIELD_WIDTHS).optional(),
});

const createSchema = z.object({
  key: optionalText,
  name: z.string().trim().min(1, 'Name is required'),
  fields: z
    .array(fieldSchema)
    .refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, {
      message: 'Field names must be unique',
    })
    .optional(),
  recipients: z.array(z.email('Enter valid recipient emails')).optional(),
  successMessage: optionalText,
  sendConfirmation: z.boolean().optional(),
  group: z.enum([...FORM_GROUPS, '']).optional(),
});

const submitSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  pagePath: optionalText,
  recaptchaToken: z.string().nullish(),
});

async function loadFormByKey(key) {
  const form = await Form.findOne({ key: String(key).toLowerCase() });
  if (!form) throw createError(404, 'Form not found');
  return form;
}

// Checks the submitted values against the form's fields and keeps only known fields.
function cleanSubmission(form, data) {
  const clean = {};
  for (const field of form.fields) {
    const label = field.label || field.name;
    const raw = data[field.name];

    if (field.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === 'on';
      if (field.required && !checked) throw createError(400, `${label} is required`);
      clean[field.name] = checked;
      continue;
    }

    const value = raw === undefined || raw === null ? '' : String(raw).trim();
    if (!value) {
      if (field.required) throw createError(400, `${label} is required`);
      continue;
    }
    if (value.length > MAX_VALUE_LENGTH) throw createError(400, `${label} is too long`);
    if (field.type === 'email' && !EMAIL_PATTERN.test(value)) {
      throw createError(400, `${label} must be a valid email`);
    }
    if (field.type === 'date' && Number.isNaN(Date.parse(value))) {
      throw createError(400, `${label} must be a valid date`);
    }
    if (field.type === 'select' && field.options.length && !field.options.includes(value)) {
      throw createError(400, `${label} has an invalid option`);
    }
    clean[field.name] = value;
  }
  return clean;
}

// ---------------------------------------------------------------------------------------------
// Public: /api/forms
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

publicRouter.get('/:key', async (req, res) => {
  const form = await loadFormByKey(req.params.key);
  const { key, name, fields, successMessage } = serialize(form);
  res.json({ form: { key, name, fields, successMessage } });
});

publicRouter.post('/:key/submit', formSubmitLimiter, validate(submitSchema), async (req, res) => {
  const form = await loadFormByKey(req.params.key);
  await verifyRecaptcha(req.body.recaptchaToken, req.ip);
  const data = cleanSubmission(form, req.body.data);

  const submission = await FormSubmission.create({
    form: form._id,
    data,
    pagePath: req.body.pagePath || '',
    ip: req.ip || '',
    searchText: Object.values(data).join(' ').slice(0, MAX_VALUE_LENGTH),
  });

  // A failed email never fails the request: the result is stored on the submission.
  submission.emailStatus = await sendFormNotification(form, submission);
  await submission.save();
  await sendFormConfirmation(form, submission);

  res.json({ ok: true, message: form.successMessage });
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/forms
// ---------------------------------------------------------------------------------------------

function pageList(pages) {
  const names = pages.slice(0, 5).map((page) => `${page.title} (${page.fullPath})`);
  const more = pages.length > 5 ? ` and ${pages.length - 5} more` : '';
  return `${names.join(', ')}${more}`;
}

// A form's key is how pages find it, so it stays fixed while any page uses the form.
async function lockKeyInUse(body, doc) {
  if (!doc || body.key === undefined) return;
  const wanted = slugify(body.key);
  if (!wanted || wanted === doc.key) return;
  const pages = await pagesUsingForm(doc.key);
  if (pages.length) {
    throw createError(
      409,
      `The key cannot change while pages use this form: ${pageList(pages)}. Remove the form from those pages first.`,
    );
  }
}

async function refuseDeleteInUse(doc) {
  const pages = await pagesUsingForm(doc.key);
  if (pages.length) {
    throw createError(
      409,
      `This form is used on ${pageList(pages)}. Remove it from those pages before deleting it.`,
    );
  }
}

const adminRouter = crudRouter({
  Model: Form,
  // The page editor lists forms for its Form block, so page editors may read the options.
  guard: requirePermission('forms', 'pages'),
  name: 'form',
  createSchema,
  slugField: 'key',
  slugFrom: 'name',
  searchFields: ['name', 'key'],
  sort: { name: 1 },
  prepare: lockKeyInUse,
  beforeDelete: refuseDeleteInUse,
  afterDelete: (previous) => FormSubmission.deleteMany({ form: previous._id }),
  // Pages using the form are regenerated through the forms tag; their paths are sent too so a
  // page whose cache entry missed the tag still updates.
  afterChange: async (doc, previous) => {
    const pages = await pagesUsingForm((doc || previous).key);
    const live = pages.filter((page) => page.live).map((page) => page.fullPath);
    if (live.length) await revalidatePages(live, [TAGS.forms]);
    else await revalidate({ tags: [TAGS.forms] });
  },
  extend: (router) => {
    // Name and key of every form, for the Form block picker in the page editor.
    router.get('/options', async (req, res) => {
      const forms = await Form.find().select('key name').sort({ name: 1 }).lean();
      res.json({
        items: forms.map((form) => ({ id: String(form._id), key: form.key, name: form.name })),
      });
    });
    // Everything else on this router is for the forms permission only.
    router.use(allow('forms'));
    router.get('/:id/usage', async (req, res) => {
      const form = await Form.findById(req.params.id).select('key').lean();
      if (!form) throw createError(404, 'form not found');
      res.json({ pages: await pagesUsingForm(form.key) });
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Admin: /api/admin/submissions
// ---------------------------------------------------------------------------------------------

const submissionsRouter = Router();
submissionsRouter.use(requirePermission('forms'));
submissionsRouter.param('id', validateIdParam);

// ?form= accepts a form key or id.
async function submissionFilter(query) {
  const filter = searchFilter(query.search, ['searchText', 'pagePath']) || {};
  if (query.form) {
    const form = mongoose.isValidObjectId(query.form)
      ? await Form.findById(query.form).select('_id')
      : await Form.findOne({ key: slugify(query.form) }).select('_id');
    filter.form = form ? form._id : new mongoose.Types.ObjectId();
  }
  if (query.read === 'true') filter.read = true;
  if (query.read === 'false') filter.read = false;
  return filter;
}

function serializeSubmission(doc) {
  const out = serialize(doc);
  delete out.searchText;
  return out;
}

submissionsRouter.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = await submissionFilter(req.query);
  const [items, total, unread] = await Promise.all([
    FormSubmission.find(filter)
      .populate('form', 'key name')
      .sort({ createdAt: -1 })
      .skip(paging.skip)
      .limit(paging.limit),
    FormSubmission.countDocuments(filter),
    FormSubmission.countDocuments({ ...filter, read: false }),
  ]);
  res.json({ ...paged(items.map(serializeSubmission), total, paging), unread });
});

submissionsRouter.get('/export', async (req, res) => {
  const filter = await submissionFilter(req.query);
  const submissions = await FormSubmission.find(filter)
    .populate('form', 'key name fields')
    .sort({ createdAt: -1 })
    .lean();

  // One column per field: the forms' own field order first, then anything else that was stored.
  const columns = [];
  const addColumn = (name) => (columns.includes(name) ? null : columns.push(name));
  for (const submission of submissions) {
    for (const field of submission.form?.fields || []) addColumn(field.name);
  }
  for (const submission of submissions) Object.keys(submission.data || {}).forEach(addColumn);

  const rows = submissions.map((submission) => [
    submission.createdAt,
    submission.form?.name || '',
    submission.pagePath,
    ...columns.map((name) => submission.data?.[name]),
    submission.emailStatus,
    submission.read ? 'yes' : 'no',
  ]);
  sendCsv(
    res,
    `submissions-${new Date().toISOString().slice(0, 10)}.csv`,
    ['Submitted', 'Form', 'Page', ...columns, 'Email status', 'Read'],
    rows,
  );
});

submissionsRouter.get('/:id', async (req, res) => {
  const submission = await FormSubmission.findById(req.params.id).populate('form', 'key name');
  if (!submission) throw createError(404, 'submission not found');
  res.json({ submission: serializeSubmission(submission) });
});

submissionsRouter.patch('/:id', validate(z.object({ read: z.boolean() })), async (req, res) => {
  const submission = await FormSubmission.findByIdAndUpdate(
    req.params.id,
    { $set: { read: req.body.read } },
    { returnDocument: 'after' },
  ).populate('form', 'key name');
  if (!submission) throw createError(404, 'submission not found');
  res.json({ submission: serializeSubmission(submission) });
});

submissionsRouter.delete('/:id', async (req, res) => {
  const submission = await FormSubmission.findByIdAndDelete(req.params.id);
  if (!submission) throw createError(404, 'submission not found');
  res.json({ ok: true });
});

module.exports = { publicRouter, adminRouter, submissionsRouter };
