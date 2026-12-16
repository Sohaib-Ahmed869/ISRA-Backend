const { Schema, model } = require('mongoose');
const { FORM_FIELD_TYPES, FORM_FIELD_WIDTHS, FORM_GROUPS } = require('../config/constants');

const fieldSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    label: { type: String, trim: true, default: '' },
    type: { type: String, enum: FORM_FIELD_TYPES, default: 'text' },
    required: { type: Boolean, default: false },
    options: { type: [String], default: [] },
    placeholder: { type: String, trim: true, default: '' },
    width: { type: String, enum: FORM_FIELD_WIDTHS, default: 'full' },
  },
  { _id: false },
);

const formSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    fields: { type: [fieldSchema], default: [] },
    // Notification recipients; falls back to Site Settings defaultNotificationEmail when empty.
    recipients: { type: [String], default: [] },
    successMessage: {
      type: String,
      trim: true,
      default: 'Thank you. We have received your message.',
    },
    // Optional confirmation email to the person who submitted (needs an email field).
    sendConfirmation: { type: Boolean, default: false },
    // What its submissions count as on the analytics dashboard; empty uses the default for its
    // key (FORM_GROUP_DEFAULTS).
    group: { type: String, enum: [...FORM_GROUPS, ''], default: '' },
  },
  { timestamps: true },
);

module.exports = model('Form', formSchema);
