const { Schema, model } = require('mongoose');
const { PERMISSIONS } = require('../config/constants');

// A custom CMS role made by the super admin: a name and the CMS areas it opens. The built-in
// roles (super admin, content manager, moderator, finance manager) live in config/constants.js.
const roleSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    permissions: { type: [{ type: String, enum: PERMISSIONS }], default: [] },
  },
  { timestamps: true },
);

module.exports = model('Role', roleSchema);
