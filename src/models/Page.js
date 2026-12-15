const { Schema, model } = require('mongoose');
const seoSchema = require('./seo');
const { PAGE_AREAS, PAGE_STATUSES, HEADER_STYLES } = require('../config/constants');

const emptyPuckData = () => ({ content: [], root: { props: {} }, zones: {} });

const pageSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, lowercase: true, trim: true },
    fullPath: { type: String, required: true, unique: true },
    parent: { type: Schema.Types.ObjectId, ref: 'Page', default: null, index: true },
    area: { type: String, enum: PAGE_AREAS, default: 'global' },
    status: { type: String, enum: PAGE_STATUSES, default: 'draft', index: true },
    draftData: { type: Schema.Types.Mixed, default: emptyPuckData },
    publishedData: { type: Schema.Types.Mixed, default: null },
    seo: { type: seoSchema, default: () => ({}) },
    headerStyle: { type: String, enum: HEADER_STYLES, default: 'solid' },
    publishedAt: { type: Date, default: null },
    // True when the saved draft holds changes the live page does not have yet.
    draftChanged: { type: Boolean, default: false },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Plain text pulled out of the published Puck data, used by site search.
    searchText: { type: String, default: '' },
  },
  { timestamps: true, minimize: false },
);

pageSchema.index({ parent: 1, slug: 1 }, { unique: true });
pageSchema.index(
  { title: 'text', searchText: 'text' },
  { weights: { title: 10, searchText: 1 }, name: 'page_text' },
);

const Page = model('Page', pageSchema);
Page.emptyPuckData = emptyPuckData;

module.exports = Page;
