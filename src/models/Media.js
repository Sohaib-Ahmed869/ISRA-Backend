const { Schema, model } = require('mongoose');
const { DEFAULT_MEDIA_FOLDER } = require('../config/constants');

const mediaSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    url: { type: String, required: true, trim: true },
    alt: { type: String, trim: true, default: '' },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    mimeType: { type: String, required: true, trim: true },
    size: { type: Number, required: true },
    folder: { type: String, trim: true, default: DEFAULT_MEDIA_FOLDER, index: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

module.exports = model('Media', mediaSchema);
