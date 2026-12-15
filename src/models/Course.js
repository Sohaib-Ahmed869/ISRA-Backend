const { Schema, model } = require('mongoose');
const { COURSE_KINDS, COURSE_STATUSES, COURSE_PART_DESIGNS } = require('../config/constants');
const { defaultPagePath } = require('../services/coursePath');

// One line of the key facts bar under a course's banner ("Duration", "Minimum 0.5 years ...").
const factSchema = new Schema(
  {
    label: { type: String, trim: true, default: '' },
    value: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

// One entry of a part's list: a feature, a question, a step, a person, a card.
const itemSchema = new Schema(
  {
    title: { type: String, trim: true, default: '' },
    text: { type: String, default: '' },
    image: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

const buttonSchema = new Schema(
  {
    label: { type: String, trim: true, default: '' },
    url: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

// One part of a section, drawn in one of the Figma designs (COURSE_PART_DESIGNS): its heading,
// text (rich text, or a table for the two table designs), picture, caption, list and buttons.
const partSchema = new Schema(
  {
    design: { type: String, enum: COURSE_PART_DESIGNS, default: 'text' },
    heading: { type: String, trim: true, default: '' },
    text: { type: String, default: '' },
    image: { type: String, trim: true, default: '' },
    caption: { type: String, trim: true, default: '' },
    items: { type: [itemSchema], default: [] },
    buttons: { type: [buttonSchema], default: [] },
  },
  { _id: false },
);

// One part of the course page: its name in the side list, the small red label over its heading
// (the name when left empty), heading, intro, picture beside them and its parts. A section
// written before parts existed keeps its rich text (body), shown as before.
const sectionSchema = new Schema(
  {
    title: { type: String, trim: true, default: '' },
    label: { type: String, trim: true, default: '' },
    heading: { type: String, trim: true, default: '' },
    intro: { type: String, default: '' },
    image: { type: String, trim: true, default: '' },
    parts: { type: [partSchema], default: [] },
    body: { type: String, default: '' },
  },
  { _id: false },
);

const faqSchema = new Schema(
  {
    question: { type: String, trim: true, default: '' },
    answer: { type: String, default: '' },
  },
  { _id: false },
);

const courseSchema = new Schema(
  {
    kind: { type: String, enum: COURSE_KINDS, default: 'university', index: true },
    status: { type: String, enum: COURSE_STATUSES, default: 'published', index: true },
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    level: { type: String, trim: true, default: '' },
    discipline: { type: String, trim: true, default: '' },
    studyMode: { type: String, trim: true, default: '' },
    location: { type: String, trim: true, default: '' },
    audience: { type: String, trim: true, default: '' },
    duration: { type: String, trim: true, default: '' },
    summary: { type: String, trim: true, default: '' },
    // The course's picture: its page banner.
    image: { type: String, trim: true, default: '' },
    // The picture behind its row in Find a Course while the pointer is on it.
    hoverImage: { type: String, trim: true, default: '' },
    // Address of the course page. Left empty, it is made from the level and the slug.
    pagePath: { type: String, trim: true, default: '' },
    order: { type: Number, default: 0 },
    // The course page (drawn with the Undergraduate Certificate design as its template).
    eyebrow: { type: String, trim: true, default: '' },
    intakeNote: { type: String, trim: true, default: '' },
    facts: { type: [factSchema], default: [] },
    sections: { type: [sectionSchema], default: [] },
    faqs: { type: [faqSchema], default: [] },
    // The closing section near the end of the course page (heading, text and picture beside
    // the Enquire and Apply buttons). Left without a heading, the section is not shown.
    closingHeading: { type: String, trim: true, default: '' },
    closingText: { type: String, trim: true, default: '' },
    closingImage: { type: String, trim: true, default: '' },
  },
  { timestamps: true },
);

// A university course without an address of its own gets one under its level.
courseSchema.pre('validate', function setPagePath() {
  if (!this.pagePath) this.pagePath = defaultPagePath(this);
});

courseSchema.index(
  { title: 'text', summary: 'text', discipline: 'text' },
  { weights: { title: 10, summary: 5, discipline: 3 }, name: 'course_text' },
);

module.exports = model('Course', courseSchema);
