const { Schema, model } = require('mongoose');
const { REDIRECT_STATUS_CODES } = require('../config/constants');

const redirectSchema = new Schema(
  {
    from: { type: String, required: true, unique: true, trim: true },
    to: { type: String, required: true, trim: true },
    statusCode: { type: Number, enum: REDIRECT_STATUS_CODES, default: 301 },
    hits: { type: Number, default: 0 },
  },
  { timestamps: true },
);

module.exports = model('Redirect', redirectSchema);
