const Page = require('../models/Page');

// Where Puck pages point at CMS records (forms by key, events by slug), so a record change in
// its own tab never leaves a page pointing at nothing.

// Calls visit(component) for every block in Puck data: the content list, zones and the slots
// nested inside block props (arrays of { type, props }).
function eachBlock(data, visit) {
  const seen = new Set();
  const walkList = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== 'object' || seen.has(item)) continue;
      seen.add(item);
      if (typeof item.type === 'string' && item.props && typeof item.props === 'object') {
        visit(item);
        for (const value of Object.values(item.props)) walkList(value);
      }
    }
  };
  if (!data || typeof data !== 'object') return;
  walkList(data.content);
  for (const zone of Object.values(data.zones || {})) walkList(zone);
}

// Form keys used by a design section's layout tree (nodes carry `form`, children in `ch`).
function treeForms(node, found) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.form === 'string' && node.form) found.add(node.form.toLowerCase());
  if (Array.isArray(node.ch)) node.ch.forEach((child) => treeForms(child, found));
}

function formKeysIn(data) {
  const found = new Set();
  eachBlock(data, (block) => {
    if (block.type === 'FormBlock' && typeof block.props.form === 'string' && block.props.form) {
      found.add(block.props.form.trim().toLowerCase());
    }
    if (block.type === 'DesignSection') treeForms(block.props.tree, found);
  });
  return found;
}

function eventSlugsIn(data) {
  const found = new Set();
  eachBlock(data, (block) => {
    if (
      block.type === 'FeaturedEvent' &&
      typeof block.props.slug === 'string' &&
      block.props.slug
    ) {
      found.add(block.props.slug.trim().toLowerCase());
    }
  });
  return found;
}

// The pages whose draft or live version uses `value` (found by `collect`), with which versions.
async function pagesUsing(collect, value) {
  const pages = await Page.find()
    .select('title fullPath status draftData publishedData')
    .sort({ fullPath: 1 })
    .lean();
  const out = [];
  for (const page of pages) {
    const draft = collect(page.draftData).has(value);
    const live = page.status === 'published' && collect(page.publishedData).has(value);
    if (draft || live) {
      out.push({
        id: String(page._id),
        title: page.title,
        fullPath: page.fullPath,
        status: page.status,
        draft,
        live,
      });
    }
  }
  return out;
}

const pagesUsingForm = (key) => pagesUsing(formKeysIn, String(key).toLowerCase());
const pagesUsingEvent = (slug) => pagesUsing(eventSlugsIn, String(slug).toLowerCase());

// Points every Featured event block from one event slug to another, in drafts and live pages.
// Returns the paths of the live pages that changed.
async function replaceEventSlug(from, to) {
  const changed = [];
  const pages = await Page.find().select('fullPath status draftData publishedData');
  for (const page of pages) {
    let touched = false;
    for (const field of ['draftData', 'publishedData']) {
      let hit = false;
      eachBlock(page[field], (block) => {
        if (block.type === 'FeaturedEvent' && block.props.slug === from) {
          block.props.slug = to;
          hit = true;
        }
      });
      if (hit) {
        page.markModified(field);
        touched = true;
        if (field === 'publishedData' && page.status === 'published') changed.push(page.fullPath);
      }
    }
    if (touched) await page.save();
  }
  return changed;
}

module.exports = {
  eachBlock,
  formKeysIn,
  eventSlugsIn,
  pagesUsingForm,
  pagesUsingEvent,
  replaceEventSlug,
};
