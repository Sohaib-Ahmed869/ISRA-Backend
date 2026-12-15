const Page = require('../models/Page');
const PageRevision = require('../models/PageRevision');
const { firstFreeSlug } = require('./slugify');
const { addPathRedirect } = require('./redirects');
const { extractPuckText } = require('./puckText');
const { createError } = require('../utils/httpError');
const { eachBlock } = require('./references');
const {
  HOME_SLUG,
  MAX_REVISIONS_PER_PAGE,
  MAX_BACKUPS_PER_PAGE,
  RECORD_TEMPLATES,
  RESOLVED_PROPS,
} = require('../config/constants');

// A root page with slug "home" is "/". Everything else is parent.fullPath + "/" + slug.
function buildFullPath(parent, slug) {
  if (!parent) return slug === HOME_SLUG ? '/' : `/${slug}`;
  return parent.fullPath === '/' ? `/${slug}` : `${parent.fullPath}/${slug}`;
}

// Lowercase slug that is unique under the given parent (and does not collide on fullPath).
function uniquePageSlug(base, parent, excludeId = null) {
  const parentId = parent ? parent._id : null;
  return firstFreeSlug(base, (candidate) => {
    const filter = {
      $or: [{ parent: parentId, slug: candidate }, { fullPath: buildFullPath(parent, candidate) }],
    };
    if (excludeId) filter._id = { $ne: excludeId };
    return Page.exists(filter);
  });
}

async function loadParent(parentId) {
  if (!parentId) return null;
  const parent = await Page.findById(parentId);
  if (!parent) throw createError(400, 'Parent page not found');
  return parent;
}

// True when `candidateId` is the page itself or sits somewhere below it.
async function isSelfOrDescendant(pageId, candidateId) {
  let current = await Page.findById(candidateId).select('parent');
  while (current) {
    if (String(current._id) === String(pageId)) return true;
    current = current.parent ? await Page.findById(current.parent).select('parent') : null;
  }
  return false;
}

// After a page's fullPath changed: rebuild fullPath for every descendant.
// Returns [{ from, to, published }] for each descendant that moved.
async function rebuildDescendantPaths(page) {
  const moved = [];
  const queue = [page];
  while (queue.length) {
    const parent = queue.shift();
    const children = await Page.find({ parent: parent._id }).select('slug fullPath status parent');
    for (const child of children) {
      const from = child.fullPath;
      const to = buildFullPath(parent, child.slug);
      if (from !== to) {
        child.fullPath = to;
        await Page.updateOne({ _id: child._id }, { $set: { fullPath: to } });
        moved.push({ from, to, published: child.status === 'published' });
      }
      queue.push(child);
    }
  }
  return moved;
}

// Applies a slug and/or parent change. Rebuilds fullPath for the page and all descendants and
// creates a 301 from every old path that was published. Returns the list of moved paths.
async function movePage(page, { slug, parentId }) {
  const oldPath = page.fullPath;
  const parentChanged =
    parentId !== undefined && String(parentId || '') !== String(page.parent || '');

  if (parentChanged && parentId && (await isSelfOrDescendant(page._id, parentId))) {
    throw createError(400, 'A page cannot be moved under itself');
  }

  const parent = await loadParent(parentChanged ? parentId : page.parent);
  const slugChanged = slug !== undefined && slug !== page.slug;
  if (!slugChanged && !parentChanged) return [];

  page.parent = parent ? parent._id : null;
  page.slug = await uniquePageSlug(slugChanged ? slug : page.slug, parent, page._id);
  page.fullPath = buildFullPath(parent, page.slug);
  if (page.fullPath === oldPath) return [];

  // Save the page first: descendants are rebuilt from the stored parent path.
  await page.save();
  const moved = [
    { from: oldPath, to: page.fullPath, published: page.status === 'published' },
    ...(await rebuildDescendantPaths(page)),
  ];
  for (const move of moved) {
    if (move.published) await addPathRedirect(move.from, move.to);
  }
  return moved;
}

// [{ title, path }] from the top level ancestor down to the page itself.
async function buildBreadcrumbs(page) {
  const crumbs = [{ title: page.title, path: page.fullPath }];
  let parentId = page.parent;
  const seen = new Set([String(page._id)]);
  while (parentId && !seen.has(String(parentId))) {
    seen.add(String(parentId));
    const parent = await Page.findById(parentId).select('title fullPath parent');
    if (!parent) break;
    crumbs.unshift({ title: parent.title, path: parent.fullPath });
    parentId = parent.parent;
  }
  return crumbs;
}

// Puck data as JSON without the props blocks fill in from CMS records when drawn, so a changed
// course list or form definition alone never counts as an edit of the page.
function comparable(data) {
  if (!data) return '';
  const copy = JSON.parse(JSON.stringify(data));
  eachBlock(copy, (block) => {
    for (const name of RESOLVED_PROPS[block.type] || []) delete block.props[name];
  });
  return JSON.stringify(copy);
}

// True when the draft would change the live page on publish (always true for a hidden page).
function draftDiffers(page) {
  if (page.status !== 'published' || !page.publishedData) return true;
  return comparable(page.draftData) !== comparable(page.publishedData);
}

// Which record kind the page is the layout for, or null.
const templateKind = (page) => RECORD_TEMPLATES[page.fullPath] || null;

const stamp = (date) => date.toISOString().slice(0, 16).replace('T', ' ');

// Copies draft -> published, stamps the page and records a revision (keeping the last 20).
async function publishPage(page, { user = null, label = '' } = {}) {
  const now = new Date();
  page.publishedData = page.draftData;
  page.markModified('publishedData');
  page.status = 'published';
  page.publishedAt = now;
  page.draftChanged = false;
  page.searchText = extractPuckText(page.publishedData);
  if (user) page.updatedBy = user._id;
  await page.save();

  await PageRevision.create({
    page: page._id,
    data: page.publishedData,
    kind: 'published',
    label: label || `Published ${stamp(now)}`,
    createdBy: user ? user._id : null,
  });
  await pruneRevisions(page._id);
  return page;
}

// Keeps the current draft as a backup revision before something replaces it, so a restore or
// revert can itself be undone. Skipped when the draft is the same as the live page.
async function backupDraft(page, { user = null, label }) {
  if (!draftDiffers(page) && page.status === 'published') return null;
  const backup = await PageRevision.create({
    page: page._id,
    data: page.draftData,
    kind: 'backup',
    label: label || `Draft kept ${stamp(new Date())}`,
    createdBy: user ? user._id : null,
  });
  await pruneRevisions(page._id);
  return backup;
}

// Replaces the draft (restore or revert): backup first, then the new draft.
async function replaceDraft(page, data, { user = null, label } = {}) {
  await backupDraft(page, { user, label });
  page.draftData = data;
  page.markModified('draftData');
  page.draftChanged = draftDiffers(page);
  if (user) page.updatedBy = user._id;
  await page.save();
  return page;
}

async function pruneRevisions(pageId) {
  const stale = [];
  for (const [kind, keep] of [
    ['published', MAX_REVISIONS_PER_PAGE],
    ['backup', MAX_BACKUPS_PER_PAGE],
  ]) {
    // Revisions from before kinds existed are publish revisions.
    const filter = kind === 'published' ? { kind: { $ne: 'backup' } } : { kind };
    const old = await PageRevision.find({ page: pageId, ...filter })
      .sort({ createdAt: -1, _id: -1 })
      .skip(keep)
      .select('_id');
    stale.push(...old);
  }
  if (stale.length) await PageRevision.deleteMany({ _id: { $in: stale.map((r) => r._id) } });
}

module.exports = {
  buildFullPath,
  uniquePageSlug,
  loadParent,
  movePage,
  buildBreadcrumbs,
  publishPage,
  pruneRevisions,
  draftDiffers,
  replaceDraft,
  templateKind,
};
