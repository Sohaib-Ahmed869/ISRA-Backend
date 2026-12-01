const { Schema, model } = require('mongoose');
const { ROLES } = require('../config/constants');

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ROLES, default: 'editor' },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = model('User', userSchema);
