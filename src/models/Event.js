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
    // The event page as designed: a line above the speakers, the "Plan your visit" cards that
    // are not worked out from the dates and place, and the heading and words of the
    // registration form. An empty one leaves its part out of the page.
    speakersIntro: { type: String, trim: true, default: '' },
    // What each speaker does at this event, in the order of speakers (shown on their card in
    // place of the short bio from People).
    speakerNotes: { type: [String], default: [] },
    // The When card in words ("Closes Monday 14 September, 11:55pm"), in place of the dates.
    whenNote: { type: String, trim: true, default: '' },
    // The extra tick box on the registration form ("Send me the Friday reminder with the running
    // total"): its words. Empty leaves the box off.
    reminderOption: { type: String, trim: true, default: '' },
    // The word on the event's card in lists ("Annual Conference", "Symposium"); empty shows its
    // category's name.
    cardLabel: { type: String, trim: true, default: '' },
    whoFor: { type: String, trim: true, default: '' },
    howToTakePart: { type: String, trim: true, default: '' },
    joiningIn: { type: String, trim: true, default: '' },
    accessibility: { type: String, trim: true, default: '' },
    registrationHeading: { type: String, trim: true, default: '' },
    registrationText: { type: String, trim: true, default: '' },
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
