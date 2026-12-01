const { Schema, model } = require('mongoose');
const seoSchema = require('./seo');
const { ARTICLE_TYPES } = require('../config/constants');

const articleSchema = new Schema(
  {
    type: { type: String, enum: ARTICLE_TYPES, default: 'article', index: true },
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    excerpt: { type: String, trim: true, default: '' },
    body: { type: String, default: '' },
    authors: { type: [String], default: [] },
    cover: { type: String, trim: true, default: '' },
    pdf: { type: String, trim: true, default: '' },
    // Public when set and not in the future; null keeps the record as a draft.
    publishedAt: { type: Date, default: () => new Date(), index: true },
    categories: { type: [String], default: [] },
    featured: { type: Boolean, default: false },
    seo: { type: seoSchema, default: () => ({}) },
  },
  { timestamps: true },
);

articleSchema.index(
  { title: 'text', excerpt: 'text', body: 'text' },
  { weights: { title: 10, excerpt: 5, body: 1 }, name: 'article_text' },
);

module.exports = model('Article', articleSchema);
