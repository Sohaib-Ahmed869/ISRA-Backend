const { Schema } = require('mongoose');

// Shared SEO fields for Page, Event and Article (and the site wide default in SiteSettings).
const seoSchema = new Schema(
  {
    metaTitle: { type: String, trim: true, default: '' },
    metaDescription: { type: String, trim: true, default: '' },
    canonical: { type: String, trim: true, default: '' },
    ogImage: { type: String, trim: true, default: '' },
    noindex: { type: Boolean, default: false },
  },
  { _id: false },
);

module.exports = seoSchema;
