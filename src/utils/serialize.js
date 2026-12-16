const mongoose = require('mongoose');

// Never sent to anyone: password hashes and donor verify or reset codes.
const HIDDEN_KEYS = new Set([
  '__v',
  'passwordHash',
  'passwordChangedAt',
  'codeHash',
  'codePurpose',
  'codeExpiresAt',
  'codeAttempts',
]);

function clean(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof mongoose.Types.ObjectId) return value.toString();
  if (value instanceof Date) return value;
  if (Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value === 'object') {
    const out = {};
    if (value._id !== undefined && value._id !== null) out.id = String(value._id);
    for (const [key, inner] of Object.entries(value)) {
      if (key === '_id' || HIDDEN_KEYS.has(key)) continue;
      out[key] = clean(inner);
    }
    return out;
  }
  return value;
}

// Every document leaves the API through here: `id` instead of `_id`, no `__v`, no password hash
// and no code fields.
function serialize(doc) {
  if (doc === null || doc === undefined) return doc;
  if (Array.isArray(doc)) return doc.map(serialize);
  const plain = typeof doc.toObject === 'function' ? doc.toObject({ virtuals: false }) : doc;
  return clean(plain);
}

module.exports = { serialize };
