const { Router } = require('express');
const SiteSettings = require('../models/SiteSettings');
const { requirePermission } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { revalidate, TAGS } = require('../services/revalidate');

// Inside an object that is sent, missing or null text becomes '' so the stored shape is complete.
const text = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value ?? '');
const flag = z
  .boolean()
  .nullish()
  .transform((value) => value ?? false);
const topText = z.string().trim().optional();

const updateSchema = z.object({
  logo: topText,
  contact: z.object({ email: text, phone: text, address: text }).optional(),
  campuses: z
    .array(z.object({ name: text, address: text, email: text, phone: text, mapUrl: text }))
    .optional(),
  socials: z.array(z.object({ platform: text, url: text })).optional(),
  utilityLinks: z.array(z.object({ label: text, url: text })).optional(),
  defaultSeo: z
    .object({
      metaTitle: text,
      metaDescription: text,
      canonical: text,
      ogImage: text,
      noindex: flag,
    })
    .optional(),
  ga4Id: topText,
  searchConsoleTag: topText,
  announcement: z.object({ enabled: flag, text, linkLabel: text, linkUrl: text }).optional(),
  footerNote: topText,
  newsletterHeading: topText,
  emailFromName: topText,
  defaultNotificationEmail: z.union([z.literal(''), z.email('Enter a valid email')]).optional(),
  receipts: z.object({ legalName: text, abn: text, address: text, taxStatement: text }).optional(),
});

// Internal fields that the public site never needs.
const PRIVATE_FIELDS = ['singleton', 'emailFromName', 'defaultNotificationEmail', 'receipts'];

function adminSettings(doc) {
  const settings = serialize(doc);
  delete settings.singleton;
  return settings;
}

function publicSettings(doc) {
  const settings = serialize(doc);
  for (const field of PRIVATE_FIELDS) delete settings[field];
  return settings;
}

// Public: /api/settings
const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  res.json({ settings: publicSettings(await SiteSettings.getSingleton()) });
});

// Admin only: /api/admin/settings
const adminRouter = Router();
adminRouter.use(requirePermission('settings'));

adminRouter.get('/', async (req, res) => {
  res.json({ settings: adminSettings(await SiteSettings.getSingleton()) });
});

adminRouter.put('/', validate(updateSchema), async (req, res) => {
  const settings = await SiteSettings.getSingleton();
  settings.set(req.body);
  await settings.save();
  await revalidate({ tags: [TAGS.settings] });
  res.json({ settings: adminSettings(settings) });
});

module.exports = { publicRouter, adminRouter, updateSchema };
