const { MAX_PAGE_SIZE } = require('../config/constants');

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parsePaging(query, defaultLimit) {
  const page = toInt(query.page, 1);
  const limit = Math.min(toInt(query.limit, defaultLimit), MAX_PAGE_SIZE);
  return { page, limit, skip: (page - 1) * limit };
}

function paged(items, total, { page, limit }) {
  return { items, total, page, pages: Math.max(1, Math.ceil(total / limit)) };
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Case insensitive "contains" filter over several fields.
function searchFilter(search, fields) {
  const term = typeof search === 'string' ? search.trim() : '';
  if (!term) return null;
  const regex = new RegExp(escapeRegex(term), 'i');
  return { $or: fields.map((field) => ({ [field]: regex })) };
}

module.exports = { parsePaging, paged, escapeRegex, searchFilter };
