const { Schema, model } = require('mongoose');
const seoSchema = require('./seo');
const { EVENT_LOCATIONS, RECORD_STATUSES } = require('../config/constants');

const eventSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    summary: { type: String, trim: true, default: '' },
    body: { type: String, default: '' },
    startAt: { type: Date, required: true, index: true },
    endAt: { type: Date, default: null },
    allDay: { type: Boolean, default: false },
    location: { type: String, enum: EVENT_LOCATIONS, default: 'sydney' },
    venue: { type: String, trim: true, default: '' },
    address: { type: String, trim: true, default: '' },
    category: { type: Schema.Types.ObjectId, ref: 'EventCategory', default: null },
    // Who the event is for and who speaks, as short labels ("Women", "Youth"; "Dr Amina Karim").
    // The site's event list filters offer the labels that published events use.
    audience: { type: [String], default: [] },
    speakers: { type: [String], default: [] },
    image: { type: String, trim: true, default: '' },
    gallery: { type: [String], default: [] },
    priceLabel: { type: String, trim: true, default: '' },
    registrationUrl: { type: String, trim: true, default: '' },
    featured: { type: Boolean, default: false },
    status: { type: String, enum: RECORD_STATUSES, default: 'draft', index: true },
    seo: { type: seoSchema, default: () => ({}) },
  },
  { timestamps: true },
);

eventSchema.index(
  { title: 'text', summary: 'text', body: 'text' },
  { weights: { title: 10, summary: 5, body: 1 }, name: 'event_text' },
);

module.exports = model('Event', eventSchema);
