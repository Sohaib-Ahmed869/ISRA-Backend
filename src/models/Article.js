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
    // A publication's page (Publication Detail): what kind of work it is ("Research report"),
    // its length, its key findings (the numbered At a glance list) and the three answers under
    // "Why this work matters". An empty field leaves its part off the page.
    kind: { type: String, trim: true, default: '' },
    pages: { type: Number, min: 0, default: null },
    findings: { type: [String], default: [] },
    whyAsked: { type: String, trim: true, default: '' },
    whoStudied: { type: String, trim: true, default: '' },
    limits: { type: String, trim: true, default: '' },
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
