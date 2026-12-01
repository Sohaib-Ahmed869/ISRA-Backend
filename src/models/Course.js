const { Schema, model } = require('mongoose');
const { COURSE_KINDS } = require('../config/constants');

const courseSchema = new Schema(
  {
    kind: { type: String, enum: COURSE_KINDS, default: 'university', index: true },
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    level: { type: String, trim: true, default: '' },
    discipline: { type: String, trim: true, default: '' },
    studyMode: { type: String, trim: true, default: '' },
    location: { type: String, trim: true, default: '' },
    audience: { type: String, trim: true, default: '' },
    duration: { type: String, trim: true, default: '' },
    summary: { type: String, trim: true, default: '' },
    image: { type: String, trim: true, default: '' },
    // Path of the CMS page that holds the full course or program detail.
    pagePath: { type: String, trim: true, default: '' },
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);

courseSchema.index(
  { title: 'text', summary: 'text', discipline: 'text' },
  { weights: { title: 10, summary: 5, discipline: 3 }, name: 'course_text' },
);

module.exports = model('Course', courseSchema);
