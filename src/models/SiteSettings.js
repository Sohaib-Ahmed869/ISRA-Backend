const { Schema, model } = require('mongoose');
const seoSchema = require('./seo');
const { DEFAULT_EMAIL_FROM_NAME } = require('../config/constants');

const text = { type: String, trim: true, default: '' };

const campusSchema = new Schema(
  { name: text, address: text, email: text, phone: text, mapUrl: text },
  { _id: false },
);
const socialSchema = new Schema({ platform: text, url: text }, { _id: false });
const linkSchema = new Schema({ label: text, url: text }, { _id: false });

const siteSettingsSchema = new Schema(
  {
    // Fixed key so the collection can only ever hold one document.
    singleton: { type: String, default: 'site', unique: true, immutable: true },
    logo: text,
    contact: {
      email: text,
      phone: text,
      address: text,
    },
    campuses: { type: [campusSchema], default: [] },
    socials: { type: [socialSchema], default: [] },
    utilityLinks: { type: [linkSchema], default: [] },
    defaultSeo: { type: seoSchema, default: () => ({}) },
    ga4Id: text,
    searchConsoleTag: text,
    announcement: {
      enabled: { type: Boolean, default: false },
      text,
      linkLabel: text,
      linkUrl: text,
    },
    footerNote: text,
    newsletterHeading: text,
    emailFromName: { type: String, trim: true, default: DEFAULT_EMAIL_FROM_NAME },
    defaultNotificationEmail: text,
    // Printed on donation receipts and statements. Blank fields are not printed.
    receipts: {
      legalName: text,
      abn: text,
      address: text,
      taxStatement: text,
    },
  },
  { timestamps: true },
);

// Returns the singleton, creating it with defaults on first use.
siteSettingsSchema.statics.getSingleton = async function getSingleton() {
  const existing = await this.findOne({ singleton: 'site' });
  if (existing) return existing;
  try {
    return await this.create({ singleton: 'site' });
  } catch (err) {
    // Two first reads at the same time: the other one won, use its document.
    if (err.code === 11000) return this.findOne({ singleton: 'site' });
    throw err;
  }
};

module.exports = model('SiteSettings', siteSettingsSchema);
