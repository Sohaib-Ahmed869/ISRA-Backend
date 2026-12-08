const { Schema, model } = require('mongoose');
const { PERSON_GROUPS } = require('../config/constants');

const personSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, trim: true, default: '' },
    // Job title as an article's author box shows it ("Senior Research Fellow, ...").
    position: { type: String, trim: true, default: '' },
    group: { type: String, enum: PERSON_GROUPS, default: 'staff', index: true },
    photo: { type: String, trim: true, default: '' },
    shortBio: { type: String, trim: true, default: '' },
    bio: { type: String, default: '' },
    // What a researcher teaches: short labels the site's researcher list filters by.
    teaches: { type: [String], default: [] },
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);

module.exports = model('Person', personSchema);
