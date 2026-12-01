const { Schema, model } = require('mongoose');

const pageRevisionSchema = new Schema(
  {
    page: { type: Schema.Types.ObjectId, ref: 'Page', required: true, index: true },
    data: { type: Schema.Types.Mixed, required: true },
    label: { type: String, trim: true, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, minimize: false },
);

module.exports = model('PageRevision', pageRevisionSchema);
