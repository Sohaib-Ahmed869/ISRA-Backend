// Loads content from scripts/seed/*.json. Safe to run twice: everything is upserted by its
// natural key (page path, slug, form key, navigation key).
//
//   settings.json         object, merged into the Site Settings singleton
//   navigation.json       { header: [items], footer: [items], bottomBar: [items] }
//   eventCategories.json  [{ name, slug?, order? }]
//   funds.json            [{ name, slug?, description?, image?, active?, order? }]
//   forms.json            [{ key, name, fields, recipients?, successMessage? }]
//   pages.json            [{ path, title, area?, headerStyle?, seo?, data?, publish? }]
//   pages/*.json          one page per file, same shape as a pages.json record. Blocks in
//                         data.content (and in slots) may leave out props.id; a stable id is
//                         generated from the page path and the block position.
//   events.json           [{ title, slug?, startAt, category? (slug), ... }]
//   articles.json         [{ title, slug?, type?, ... }]
//   courses.json          [{ title, slug?, kind?, ... }]
//   people.json           [{ name, group?, order?, role?, ... }]   matched by name + group (+ order
//                         when given, so two entries of the same name stay two)
//
// A file that does not exist is skipped.
require('dotenv').config({ quiet: true });

const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { connectDb } = require('../src/config/db');
const Page = require('../src/models/Page');
const Event = require('../src/models/Event');
const EventCategory = require('../src/models/EventCategory');
const Article = require('../src/models/Article');
const Course = require('../src/models/Course');
const Person = require('../src/models/Person');
const Navigation = require('../src/models/Navigation');
const SiteSettings = require('../src/models/SiteSettings');
const Form = require('../src/models/Form');
const Fund = require('../src/models/Fund');
const { z } = require('../src/middleware/validate');
const { navItem } = require('../src/routes/navigation');
const { updateSchema: settingsSchema } = require('../src/routes/settings');
const { slugify } = require('../src/services/slugify');
const { normalizePath } = require('../src/services/redirects');
const { buildFullPath, publishPage } = require('../src/services/pages');
const { NAVIGATION_KEYS, HOME_SLUG } = require('../src/config/constants');

const SEED_DIR = path.join(__dirname, 'seed');

function readJson(dir, file) {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

// Upserts each record by slug (generated from `from` when the JSON has none).
async function upsertBySlug(Model, records, { from = 'title', field = 'slug', map = (r) => r }) {
  for (const record of records) {
    const data = await map({ ...record });
    data[field] = slugify(data[field] || data[from]);
    await Model.findOneAndUpdate(
      { [field]: data[field] },
      { $set: data },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
  }
  return records.length;
}

async function seedSettings(data) {
  const settings = await SiteSettings.getSingleton();
  settings.set(settingsSchema.parse(data));
  await settings.save();
  return 1;
}

async function seedNavigation(data) {
  let count = 0;
  for (const key of NAVIGATION_KEYS) {
    if (!data[key]) continue;
    const items = z.array(navItem).parse(data[key]);
    await Navigation.findOneAndUpdate({ key }, { $set: { items } }, { upsert: true });
    count += 1;
  }
  return count;
}

// Reads every file in seed/pages/ as one page record.
function readPageFiles(dir) {
  const folder = path.join(dir, 'pages');
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')));
}

// Gives every block a stable props.id (Puck needs one) so seed files stay readable
// and a second run produces identical data.
function withBlockIds(data, pagePath) {
  if (!data || !Array.isArray(data.content)) return data;
  const prefix = pagePath.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home';
  const visit = (blocks, trail) =>
    blocks.map((block, index) => {
      const here = `${trail}${index}`;
      const props = { ...(block.props || {}) };
      if (!props.id) props.id = `${block.type}-${prefix}-${here}`;
      for (const [key, value] of Object.entries(props)) {
        const isSlot =
          Array.isArray(value) &&
          value.length > 0 &&
          value.every((item) => item && item.type && item.props);
        if (isSlot) props[key] = visit(value, `${here}-${key}-`);
      }
      return { ...block, props };
    });
  return {
    root: { props: {} },
    zones: {},
    ...data,
    content: visit(data.content, ''),
  };
}

// Parents first, so "/about" exists before "/about/our-story".
async function seedPages(records) {
  const pages = records
    .map((record) => ({ ...record, path: normalizePath(record.path) }))
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);

  for (const record of pages) {
    const segments = record.path.split('/').filter(Boolean);
    const slug = segments.length ? segments[segments.length - 1] : HOME_SLUG;
    const parentPath = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : null;
    const parent = parentPath ? await Page.findOne({ fullPath: parentPath }) : null;
    if (parentPath && !parent) {
      throw new Error(`pages.json: parent ${parentPath} of ${record.path} does not exist`);
    }

    let page = await Page.findOne({ fullPath: record.path });
    if (!page) {
      page = new Page({
        slug,
        parent: parent ? parent._id : null,
        fullPath: buildFullPath(parent, slug),
      });
    }
    page.title = record.title;
    if (record.area) page.area = record.area;
    if (record.headerStyle) page.headerStyle = record.headerStyle;
    if (record.seo) page.seo = record.seo;
    // Without "data" an existing page keeps whatever the editors built.
    if (record.data) {
      page.draftData = withBlockIds(record.data, record.path);
      page.markModified('draftData');
    }
    await page.save();

    const changed = JSON.stringify(page.draftData) !== JSON.stringify(page.publishedData);
    if (record.publish && (page.status !== 'published' || changed)) {
      await publishPage(page, { label: 'Seeded' });
    }
  }
  return pages.length;
}

async function seedEvents(records) {
  return upsertBySlug(Event, records, {
    map: async (record) => {
      if (record.category) {
        const category = await EventCategory.findOne({ slug: slugify(record.category) });
        if (!category) throw new Error(`events.json: unknown category ${record.category}`);
        record.category = category._id;
      }
      return record;
    },
  });
}

async function seedPeople(records) {
  for (const record of records) {
    await Person.findOneAndUpdate(
      {
        name: record.name,
        group: record.group || 'staff',
        ...(record.order === undefined ? {} : { order: record.order }),
      },
      { $set: record },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
  }
  return records.length;
}

// Order matters: categories before events, parents before child pages.
const STEPS = [
  ['settings.json', seedSettings],
  ['navigation.json', seedNavigation],
  ['eventCategories.json', (records) => upsertBySlug(EventCategory, records, { from: 'name' })],
  ['funds.json', (records) => upsertBySlug(Fund, records, { from: 'name' })],
  ['forms.json', (records) => upsertBySlug(Form, records, { from: 'name', field: 'key' })],
  ['pages.json', seedPages],
  ['events.json', seedEvents],
  ['articles.json', (records) => upsertBySlug(Article, records, {})],
  ['courses.json', (records) => upsertBySlug(Course, records, {})],
  ['people.json', seedPeople],
];

async function seedContent({ dir = SEED_DIR, log = console.log } = {}) {
  const summary = {};
  for (const [file, run] of STEPS) {
    let data = readJson(dir, file);
    if (file === 'pages.json') {
      const extra = readPageFiles(dir);
      if (extra.length > 0) data = [...(data || []), ...extra];
    }
    if (data === null) continue;
    summary[file] = await run(data);
    log(`Seeded ${file} (${summary[file]})`);
  }
  return summary;
}

async function main() {
  await connectDb();
  await seedContent();
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('seed:content failed:', err.message);
    process.exit(1);
  });
}

module.exports = { seedContent, withBlockIds };
