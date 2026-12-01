const { Schema, model } = require('mongoose');
const { NAVIGATION_KEYS } = require('../config/constants');

// items is a nested tree: { label, url, children: [item], image, cta: { label, url }, description }.
// The shape is checked by the zod schema in routes/navigation.js before it is stored.
const navigationSchema = new Schema(
  {
    key: { type: String, enum: NAVIGATION_KEYS, required: true, unique: true },
    items: { type: [Schema.Types.Mixed], default: [] },
  },
  { timestamps: true },
);

module.exports = model('Navigation', navigationSchema);
