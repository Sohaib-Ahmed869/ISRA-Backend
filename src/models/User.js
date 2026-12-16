const { Schema, model } = require('mongoose');

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    // A built-in role key (config/constants.js BUILT_IN_ROLES) or a custom Role's key.
    role: { type: String, trim: true, default: 'content-manager' },
    lastLoginAt: { type: Date, default: null },
    // Access revoked by a super admin: no sign in, and every open session ends at once. The
    // account and its history stay; restoring it gives access back.
    revokedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    revokeReason: { type: String, trim: true, default: '' },
    // Sessions signed in before this (a password set by a super admin) end.
    passwordChangedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = model('User', userSchema);
