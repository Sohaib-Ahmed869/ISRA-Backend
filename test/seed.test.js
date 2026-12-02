const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { setup, teardown } = require('./helpers');
const { seedContent } = require('../scripts/seedContent');
const { seedAdmin } = require('../scripts/seedAdmin');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

async function counts() {
  const out = {};
  for (const name of mongoose.modelNames()) {
    out[name] = await mongoose.model(name).countDocuments();
  }
  return out;
}

test('seed:content loads the sample JSON and is safe to run twice', async () => {
  await seedContent({ log: () => {} });
  const first = await counts();
  assert.equal(first.Navigation, 3);
  assert.equal(first.SiteSettings, 1);
  assert.ok(first.Fund >= 3);
  assert.ok(first.EventCategory >= 3);
  assert.ok(first.Form >= 1);

  await seedContent({ log: () => {} });
  assert.deepEqual(await counts(), first);

  // The seeded content is served by the public API in the contract shapes.
  const header = await ctx.request.get('/api/navigation/header').expect(200);
  const item = header.body.navigation.items[0];
  assert.deepEqual(Object.keys(item).sort(), [
    'children',
    'cta',
    'description',
    'image',
    'label',
    'url',
  ]);
  for (const key of ['footer', 'bottomBar']) {
    const res = await ctx.request.get(`/api/navigation/${key}`).expect(200);
    assert.ok(res.body.navigation.items.length > 0);
  }

  const funds = await ctx.request.get('/api/funds').expect(200);
  assert.equal(funds.body.items.length, first.Fund);
  const categories = await ctx.request.get('/api/event-categories').expect(200);
  assert.equal(categories.body.items.length, first.EventCategory);
  const settings = await ctx.request.get('/api/settings').expect(200);
  assert.ok(settings.body.settings.newsletterHeading);

  const form = await ctx.request.get('/api/forms/newsletter').expect(200);
  assert.equal(form.body.form.fields[0].type, 'email');
  assert.equal(form.body.form.fields[0].options.length, 0);

  const home = await ctx.request.get('/api/pages/by-path?path=/').expect(200);
  assert.equal(home.body.page.fullPath, '/');
  // The homepage comes from seed/pages/home.json; every block gets a stable id.
  assert.ok(home.body.page.data.content.length > 0);
  assert.ok(home.body.page.data.content.every((block) => block.props.id));
});

// A seed record without "data" only sets the title and settings: it starts the page empty and
// never replaces what editors built. Uses its own seed folder so it does not depend on which
// pages the real seed happens to contain.
test('seed:content does not overwrite page content built by editors', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isra-seed-'));
  fs.writeFileSync(
    path.join(dir, 'pages.json'),
    JSON.stringify([{ path: '/seed-rule-test', title: 'Seed rule test', publish: true }]),
  );

  await seedContent({ dir, log: () => {} });
  const first = await ctx.request.get('/api/pages/by-path?path=/seed-rule-test').expect(200);
  assert.deepEqual(first.body.page.data, { content: [], root: { props: {} }, zones: {} });

  const data = {
    content: [{ type: 'Hero', props: { heading: 'Built in the CMS' } }],
    root: { props: {} },
    zones: {},
  };
  await ctx.asEditor.put(`/api/pages/${first.body.page.id}`).send({ draftData: data }).expect(200);
  await ctx.asEditor.post(`/api/pages/${first.body.page.id}/publish`).expect(200);

  await seedContent({ dir, log: () => {} });
  const after = await ctx.request.get('/api/pages/by-path?path=/seed-rule-test').expect(200);
  assert.deepEqual(after.body.page.data, data);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('seed:admin creates the admin once and resets the password on a second run', async () => {
  const first = await seedAdmin({ email: 'Seed@Test.local', password: 'first-password' });
  assert.equal(first.created, true);
  assert.equal(first.user.role, 'admin');
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'seed@test.local', password: 'first-password' })
    .expect(200);

  const second = await seedAdmin({ email: 'seed@test.local', password: 'second-password' });
  assert.equal(second.created, false);
  assert.equal(String(second.user._id), String(first.user._id));
  await ctx.request
    .post('/api/auth/login')
    .send({ email: 'seed@test.local', password: 'second-password' })
    .expect(200);
});

test('page seed files get stable block ids, including blocks inside slots', () => {
  const { withBlockIds } = require('../scripts/seedContent');
  const data = {
    content: [
      { type: 'PageHero', props: { heading: 'Hello' } },
      {
        type: 'Section',
        props: { content: [{ type: 'RichText', props: { body: '<p>x</p>' } }], id: 'kept' },
      },
    ],
  };
  const first = withBlockIds(data, '/about/overview');
  const second = withBlockIds(data, '/about/overview');
  assert.deepEqual(first, second);
  assert.equal(first.content[0].props.id, 'PageHero-about-overview-0');
  assert.equal(first.content[1].props.id, 'kept');
  assert.equal(first.content[1].props.content[0].props.id, 'RichText-about-overview-1-content-0');
  assert.deepEqual(first.root, { props: {} });
  assert.equal(withBlockIds(data, '/').content[0].props.id, 'PageHero-home-0');
});
