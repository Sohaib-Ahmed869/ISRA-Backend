const { MAX_SEARCH_TEXT_LENGTH } = require('../config/constants');

// Keys that never hold readable copy.
const SKIP_KEYS = new Set(['id', 'type', 'url', 'href', 'src', 'image', 'anchor', 'anchorId']);
const NOT_COPY = /^(https?:|mailto:|tel:|\/|#|data:)/i;

function cleanText(value) {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function walk(node, out) {
  if (node === null || node === undefined) return;
  if (typeof node === 'string') {
    const text = cleanText(node);
    if (text && /[a-z]/i.test(text) && !NOT_COPY.test(text)) out.push(text);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) walk(item, out);
    return;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_KEYS.has(key) && typeof value === 'string') continue;
      walk(value, out);
    }
  }
}

// Collects every string prop from Puck JSON: root props, content, zones and nested slot arrays.
function extractPuckText(data) {
  if (!data || typeof data !== 'object') return '';
  const out = [];
  walk(data.root && data.root.props, out);
  walk(data.content, out);
  walk(data.zones, out);
  return [...new Set(out)].join(' ').slice(0, MAX_SEARCH_TEXT_LENGTH);
}

module.exports = { extractPuckText };
