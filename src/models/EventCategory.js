const { Schema, model } = require('mongoose');

const eventCategorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);

module.exports = model('EventCategory', eventCategorySchema);
