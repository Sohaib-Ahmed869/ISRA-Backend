const MAX_SLUG_LENGTH = 80;

// "Our Story & Mission" -> "our-story-and-mission"
function slugify(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
}

// Tries base, base-2, base-3 ... until isTaken(candidate) resolves false.
async function firstFreeSlug(base, isTaken) {
  const root = slugify(base) || 'item';
  let candidate = root;
  let n = 1;
  while (await isTaken(candidate)) {
    n += 1;
    candidate = `${root}-${n}`;
  }
  return candidate;
}

// Unique within one collection (events, articles, courses, funds, ...).
function uniqueSlug(Model, base, { excludeId = null, field = 'slug' } = {}) {
  return firstFreeSlug(base, (candidate) => {
    const filter = { [field]: candidate };
    if (excludeId) filter._id = { $ne: excludeId };
    return Model.exists(filter);
  });
}

module.exports = { slugify, firstFreeSlug, uniqueSlug };
