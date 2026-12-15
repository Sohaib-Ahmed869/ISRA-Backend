const { Schema, model } = require('mongoose');
const { REVISION_KINDS } = require('../config/constants');

const pageRevisionSchema = new Schema(
  {
    page: { type: Schema.Types.ObjectId, ref: 'Page', required: true, index: true },
    data: { type: Schema.Types.Mixed, required: true },
    label: { type: String, trim: true, default: '' },
    // published: the page as it went live. backup: a draft kept before a restore or revert.
    kind: { type: String, enum: REVISION_KINDS, default: 'published' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, minimize: false },
);

module.exports = model('PageRevision', pageRevisionSchema);
