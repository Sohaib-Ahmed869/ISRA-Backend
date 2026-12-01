const { Schema, model } = require('mongoose');
const { EMAIL_STATUSES } = require('../config/constants');

const formSubmissionSchema = new Schema(
  {
    form: { type: Schema.Types.ObjectId, ref: 'Form', required: true, index: true },
    data: { type: Schema.Types.Mixed, default: {} },
    pagePath: { type: String, trim: true, default: '' },
    ip: { type: String, default: '' },
    emailStatus: { type: String, enum: EMAIL_STATUSES, default: 'pending' },
    read: { type: Boolean, default: false },
    // Flattened copy of the values so the admin can search submissions.
    searchText: { type: String, default: '' },
  },
  { timestamps: true, minimize: false },
);

module.exports = model('FormSubmission', formSubmissionSchema);
