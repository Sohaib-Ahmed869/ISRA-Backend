const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, stubFetch } = require('./helpers');
const PageRevision = require('../src/models/PageRevision');
const { extractPuckText } = require('../src/services/puckText');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const puck = (text) => ({
  content: [{ type: 'Hero', props: { id: 'Hero-1', heading: text, image: '/img/hero.jpg' } }],
  root: { props: { title: 'Root title' } },
  zones: {},
});

const byPath = (path) => ctx.request.get('/api/pages/by-path').query({ path });

// Shared between the tests below, which run in order.
let about;
let story;

test('create: slug is generated, fullPath starts with /, puck data has the default shape', async () => {
  const res = await ctx.asEditor.post('/api/pages').send({ title: 'About ISRA' }).expect(201);
  about = res.body.page;
  assert.equal(about.slug, 'about-isra');
  assert.equal(about.fullPath, '/about-isra');
  assert.equal(about.parent, null);
  assert.equal(about.status, 'draft');
  assert.equal(about.area, 'global');
  assert.equal(about.headerStyle, 'solid');
  assert.deepEqual(about.draftData, { content: [], root: { props: {} }, zones: {} });
  assert.equal(about.publishedData, null);
  assert.equal(about.updatedBy, String(ctx.editor._id));
  assert.equal(about._id, undefined);

  const child = await ctx.asEditor
    .post('/api/pages')
    .send({
      title: 'Our Story',
      parent: about.id,
      area: 'about',
      headerStyle: 'transparent',
      seo: { metaTitle: 'Our story | ISRA' },
      draftData: puck('How ISRA began'),
    })
    .expect(201);
  story = child.body.page;
  assert.equal(story.fullPath, '/about-isra/our-story');
  assert.equal(story.parent, about.id);
  assert.equal(story.seo.metaTitle, 'Our story | ISRA');
  assert.equal(story.seo.noindex, false);
});

test('create: home is "/", slugs are unique per parent, bad input is rejected', async () => {
  const home = await ctx.asEditor.post('/api/pages').send({ title: 'Home' }).expect(201);
  assert.equal(home.body.page.slug, 'home');
  assert.equal(home.body.page.fullPath, '/');

  const twin = await ctx.asEditor
    .post('/api/pages')
    .send({ title: 'Our Story', parent: about.id })
    .expect(201);
  assert.equal(twin.body.page.slug, 'our-story-2');
  assert.equal(twin.body.page.fullPath, '/about-isra/our-story-2');
  await ctx.asEditor.delete(`/api/pages/${twin.body.page.id}`).expect(200);

  await ctx.asEditor.post('/api/pages').send({}).expect(400);
  await ctx.asEditor.post('/api/pages').send({ title: 'X', area: 'nowhere' }).expect(400);
  await ctx.asEditor
    .post('/api/pages')
    .send({ title: 'X', parent: '64b000000000000000000000' })
    .expect(400);
});

test('a draft is not public', async () => {
  const res = await byPath('/about-isra').expect(404);
  assert.equal(typeof res.body.error, 'string');
});

test('update saves the draft without publishing or creating a revision', async () => {
  const res = await ctx.asEditor
    .put(`/api/pages/${about.id}`)
    .send({ draftData: puck('Welcome to ISRA Academy'), headerStyle: 'transparent' })
    .expect(200);
  assert.equal(res.body.page.draftData.content[0].props.heading, 'Welcome to ISRA Academy');
  assert.equal(res.body.page.status, 'draft');
  assert.equal(res.body.page.headerStyle, 'transparent');
  assert.equal(await PageRevision.countDocuments(), 0);
  await byPath('/about-isra').expect(404);
});

test('publish copies the draft, records a revision and makes the page public', async () => {
  const res = await ctx.asEditor.post(`/api/pages/${about.id}/publish`).expect(200);
  assert.equal(res.body.page.status, 'published');
  assert.ok(res.body.page.publishedAt);
  assert.deepEqual(res.body.page.publishedData, res.body.page.draftData);
  assert.equal(await PageRevision.countDocuments({ page: about.id }), 1);

  await ctx.asEditor.post(`/api/pages/${story.id}/publish`).expect(200);

  const pub = await byPath('/about-isra/our-story').expect(200);
  assert.deepEqual(Object.keys(pub.body.page).sort(), [
    'area',
    'breadcrumbs',
    'data',
    'fullPath',
    'headerStyle',
    'id',
    'publishedAt',
    'seo',
    'slug',
    'title',
    'updatedAt',
  ]);
  assert.equal(pub.body.page.data.content[0].props.heading, 'How ISRA began');
  assert.equal(pub.body.page.headerStyle, 'transparent');
  assert.deepEqual(pub.body.page.breadcrumbs, [
    { title: 'About ISRA', path: '/about-isra' },
    { title: 'Our Story', path: '/about-isra/our-story' },
  ]);

  // Path is normalised: no leading slash and a trailing slash still resolve.
  await byPath('about-isra/').expect(200);
});

test('a later draft does not change the public page until it is published', async () => {
  await ctx.asEditor
    .put(`/api/pages/${about.id}`)
    .send({ draftData: puck('Unpublished wording') })
    .expect(200);
  const pub = await byPath('/about-isra').expect(200);
  assert.equal(pub.body.page.data.content[0].props.heading, 'Welcome to ISRA Academy');
});

test('list, filters and tree', async () => {
  const list = await ctx.asEditor.get('/api/pages').expect(200);
  assert.equal(list.body.total, 3);
  assert.equal(list.body.page, 1);
  const row = list.body.items.find((item) => item.id === about.id);
  assert.equal(row.draftData, undefined);
  assert.equal(row.publishedData, undefined);
  assert.deepEqual(row.updatedBy, { id: String(ctx.editor._id), name: 'Eddie Editor' });

  const drafts = await ctx.asEditor.get('/api/pages?status=draft').expect(200);
  assert.deepEqual(
    drafts.body.items.map((item) => item.fullPath),
    ['/'],
  );
  const inAbout = await ctx.asEditor.get('/api/pages?area=about').expect(200);
  assert.equal(inAbout.body.total, 1);
  const children = await ctx.asEditor.get(`/api/pages?parent=${about.id}`).expect(200);
  assert.equal(children.body.items[0].id, story.id);
  const found = await ctx.asEditor.get('/api/pages?search=story&limit=1').expect(200);
  assert.equal(found.body.items.length, 1);

  const tree = await ctx.asEditor.get('/api/pages/tree').expect(200);
  const node = tree.body.items.find((item) => item.id === about.id);
  assert.deepEqual(Object.keys(node).sort(), [
    'children',
    'fullPath',
    'id',
    'parent',
    'slug',
    'status',
    'title',
  ]);
  assert.equal(node.children.length, 1);
  assert.equal(node.children[0].fullPath, '/about-isra/our-story');
  assert.equal(node.children[0].parent, about.id);
});

test('slug change rebuilds child paths and creates 301 redirects from the old ones', async () => {
  const res = await ctx.asEditor.put(`/api/pages/${about.id}`).send({ slug: 'About' }).expect(200);
  assert.equal(res.body.page.slug, 'about');
  assert.equal(res.body.page.fullPath, '/about');

  const child = await ctx.asEditor.get(`/api/pages/${story.id}`).expect(200);
  assert.equal(child.body.page.fullPath, '/about/our-story');

  await byPath('/about-isra').expect(404);
  await byPath('/about/our-story').expect(200);

  const redirects = await ctx.request.get('/api/redirects').expect(200);
  assert.deepEqual(redirects.body.items, [
    { from: '/about-isra', to: '/about', statusCode: 301 },
    { from: '/about-isra/our-story', to: '/about/our-story', statusCode: 301 },
  ]);
});

test('moving a draft page creates no redirect; a second move does not chain redirects', async () => {
  const draft = await ctx.asEditor.post('/api/pages').send({ title: 'Scratch' }).expect(201);
  await ctx.asEditor
    .put(`/api/pages/${draft.body.page.id}`)
    .send({ slug: 'scratch-2' })
    .expect(200);
  let redirects = await ctx.request.get('/api/redirects').expect(200);
  assert.equal(redirects.body.items.length, 2);
  await ctx.asEditor.delete(`/api/pages/${draft.body.page.id}`).expect(200);

  // /about-isra/our-story -> /about/our-story -> /about/story collapses to one hop each.
  await ctx.asEditor.put(`/api/pages/${story.id}`).send({ slug: 'story' }).expect(200);
  redirects = await ctx.request.get('/api/redirects').expect(200);
  assert.deepEqual(redirects.body.items, [
    { from: '/about-isra', to: '/about', statusCode: 301 },
    { from: '/about-isra/our-story', to: '/about/story', statusCode: 301 },
    { from: '/about/our-story', to: '/about/story', statusCode: 301 },
  ]);
});

test('parent change moves the page; a page cannot move under itself', async () => {
  const moved = await ctx.asEditor.put(`/api/pages/${story.id}`).send({ parent: null }).expect(200);
  assert.equal(moved.body.page.fullPath, '/story');
  assert.equal(moved.body.page.parent, null);

  const back = await ctx.asEditor
    .put(`/api/pages/${story.id}`)
    .send({ parent: about.id, slug: 'our-story' })
    .expect(200);
  assert.equal(back.body.page.fullPath, '/about/our-story');
  // The page lives at /about/our-story again, so nothing may redirect away from it.
  const redirects = await ctx.request.get('/api/redirects').expect(200);
  assert.equal(
    redirects.body.items.some((item) => item.from === '/about/our-story'),
    false,
  );

  const loop = await ctx.asEditor
    .put(`/api/pages/${about.id}`)
    .send({ parent: story.id })
    .expect(400);
  assert.match(loop.body.error, /under itself/);
});

test('unpublish hides the page again', async () => {
  const res = await ctx.asEditor.post(`/api/pages/${story.id}/unpublish`).expect(200);
  assert.equal(res.body.page.status, 'draft');
  await byPath('/about/our-story').expect(404);
  await ctx.asEditor.post(`/api/pages/${story.id}/publish`).expect(200);
  await byPath('/about/our-story').expect(200);
});

test('revisions list and restore', async () => {
  // Publish the newer wording so there are two revisions for the About page.
  await ctx.asEditor.post(`/api/pages/${about.id}/publish`).send({ label: 'Second' }).expect(200);

  const list = await ctx.asEditor.get(`/api/pages/${about.id}/revisions`).expect(200);
  assert.equal(list.body.items.length, 2);
  assert.equal(list.body.items[0].label, 'Second');
  assert.deepEqual(list.body.items[0].createdBy, {
    id: String(ctx.editor._id),
    name: 'Eddie Editor',
  });
  assert.equal(list.body.items[0].data, undefined);
  assert.ok(list.body.items[0].createdAt);

  const first = list.body.items[1];
  const restored = await ctx.asEditor
    .post(`/api/pages/${about.id}/revisions/${first.id}/restore`)
    .expect(200);
  assert.equal(restored.body.page.draftData.content[0].props.heading, 'Welcome to ISRA Academy');
  // Restore only touches the draft.
  assert.equal(restored.body.page.publishedData.content[0].props.heading, 'Unpublished wording');

  await ctx.asEditor.post(`/api/pages/${story.id}/revisions/${first.id}/restore`).expect(404);
});

test('only the last 20 revisions are kept', async () => {
  const created = await ctx.asEditor.post('/api/pages').send({ title: 'Busy page' }).expect(201);
  const id = created.body.page.id;
  for (let i = 1; i <= 22; i += 1) {
    await ctx.asEditor
      .post(`/api/pages/${id}/publish`)
      .send({ label: `v${i}` })
      .expect(200);
  }
  const list = await ctx.asEditor.get(`/api/pages/${id}/revisions`).expect(200);
  assert.equal(list.body.items.length, 20);
  assert.equal(list.body.items[0].label, 'v22');
  assert.equal(list.body.items[19].label, 'v3');

  // Deleting the page removes its revisions too.
  await ctx.asEditor.delete(`/api/pages/${id}`).expect(200);
  assert.equal(await PageRevision.countDocuments({ page: id }), 0);
});

test('duplicate makes a draft copy with " (copy)"', async () => {
  const res = await ctx.asEditor.post(`/api/pages/${story.id}/duplicate`).expect(201);
  const copy = res.body.page;
  assert.equal(copy.title, 'Our Story (copy)');
  assert.equal(copy.status, 'draft');
  assert.equal(copy.parent, about.id);
  assert.equal(copy.fullPath, '/about/our-story-copy');
  assert.equal(copy.publishedData, null);
  assert.equal(copy.headerStyle, 'transparent');
  assert.equal(copy.seo.metaTitle, 'Our story | ISRA');
  assert.deepEqual(copy.draftData, puck('How ISRA began'));
  await ctx.asEditor.delete(`/api/pages/${copy.id}`).expect(200);
});

test('delete refuses a page with children', async () => {
  const res = await ctx.asEditor.delete(`/api/pages/${about.id}`).expect(409);
  assert.match(res.body.error, /child pages/);
  await ctx.asEditor.get(`/api/pages/not-an-id`).expect(404);
});

test('puck text extraction walks content, zones and slots', () => {
  const text = extractPuckText({
    root: { props: { title: 'Root words' } },
    content: [
      {
        type: 'Columns',
        props: {
          id: 'Columns-1',
          left: [{ type: 'RichText', props: { id: 'rt-1', body: '<p>Slot <b>copy</b></p>' } }],
          items: [{ label: 'Nested item', url: 'https://example.com/x' }],
        },
      },
    ],
    zones: { 'Columns-1:right': [{ type: 'Heading', props: { text: 'Zone heading' } }] },
  });
  for (const expected of ['Root words', 'Slot copy', 'Nested item', 'Zone heading']) {
    assert.ok(text.includes(expected), `missing "${expected}" in "${text}"`);
  }
  assert.ok(!text.includes('example.com'));
  assert.ok(!text.includes('Columns-1'));
  assert.ok(!text.includes('RichText'));
});

test('search finds published pages by title and by puck text', async () => {
  const byText = await ctx.request.get('/api/search?q=began').expect(200);
  assert.deepEqual(byText.body.items, [
    {
      type: 'page',
      title: 'Our Story',
      path: '/about/our-story',
      summary: 'Root title How ISRA began',
    },
  ]);
  assert.equal(byText.body.total, 1);

  // Partial words fall back to a contains match.
  const partial = await ctx.request.get('/api/search?q=stor').expect(200);
  assert.equal(partial.body.items[0].path, '/about/our-story');

  // The home page is still a draft, and one letter is too short.
  const draft = await ctx.request.get('/api/search?q=home').expect(200);
  assert.equal(draft.body.total, 0);
  const short = await ctx.request.get('/api/search?q=a').expect(200);
  assert.deepEqual(short.body, { items: [], total: 0 });
});

test('sitemap lists published pages only, without noindex pages', async () => {
  let res = await ctx.request.get('/api/sitemap').expect(200);
  assert.deepEqual(
    res.body.items.map((item) => item.path),
    ['/about', '/about/our-story'],
  );
  assert.ok(res.body.items[0].updatedAt);

  await ctx.asEditor
    .put(`/api/pages/${story.id}`)
    .send({ seo: { noindex: true } })
    .expect(200);
  res = await ctx.request.get('/api/sitemap').expect(200);
  assert.deepEqual(
    res.body.items.map((item) => item.path),
    ['/about'],
  );
});

test('publishing tells the frontend to revalidate the page', async (t) => {
  process.env.FRONTEND_URL = 'http://frontend.test/';
  process.env.REVALIDATE_SECRET = 'shh';
  t.after(() => {
    delete process.env.FRONTEND_URL;
    delete process.env.REVALIDATE_SECRET;
  });
  const calls = stubFetch(t);

  await ctx.asEditor.post(`/api/pages/${about.id}/publish`).expect(200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://frontend.test/api/revalidate');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['x-revalidate-secret'], 'shh');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    // The menus refresh too: a hidden page's links leave them, a published one's return.
    tags: ['page:/about', 'pages', 'navigation'],
    paths: ['/about'],
  });
});

test('a failing revalidate call never fails the request', async (t) => {
  process.env.FRONTEND_URL = 'http://frontend.test';
  process.env.REVALIDATE_SECRET = 'shh';
  t.after(() => {
    delete process.env.FRONTEND_URL;
    delete process.env.REVALIDATE_SECRET;
  });
  stubFetch(t, () => {
    throw new Error('frontend is down');
  });
  t.mock.method(console, 'error', () => {});
  await ctx.asEditor.post(`/api/pages/${about.id}/publish`).expect(200);
});

test('a hidden (unpublished) page drops out of the public menus and comes back when published', async () => {
  const res = await ctx.asEditor.post('/api/pages').send({ title: 'Menu Test Page' }).expect(201);
  const page = res.body.page;
  await ctx.asEditor.post(`/api/pages/${page.id}/publish`).expect(200);
  await ctx.asAdmin
    .put('/api/admin/navigation/footer')
    .send({
      items: [
        {
          label: 'Column',
          url: page.fullPath,
          children: [
            { label: 'The page', url: `${page.fullPath}#top` },
            { label: 'Outside', url: 'https://example.org' },
          ],
        },
        { label: 'Promo', url: '', cta: { label: 'Go', url: page.fullPath } },
        { label: 'Alone', url: page.fullPath },
      ],
    })
    .expect(200);
  const labels = (items) => items.flatMap((item) => [item.label, ...labels(item.children)]);
  const menu = async () => (await ctx.request.get('/api/navigation/footer').expect(200)).body;

  let body = await menu();
  assert.deepEqual(labels(body.navigation.items), [
    'Column',
    'The page',
    'Outside',
    'Promo',
    'Alone',
  ]);

  await ctx.asEditor.post(`/api/pages/${page.id}/unpublish`).expect(200);
  body = await menu();
  // The column keeps its other link, the promo loses its button, the lone link goes.
  assert.deepEqual(labels(body.navigation.items), ['Column', 'Outside', 'Promo']);
  assert.deepEqual(body.navigation.items[1].cta, { label: '', url: '' });
  // The admin copy of the menu is unchanged.
  const admin = await ctx.asAdmin.get('/api/admin/navigation/footer').expect(200);
  assert.equal(labels(admin.body.navigation.items).length, 5);

  await ctx.asEditor.post(`/api/pages/${page.id}/publish`).expect(200);
  body = await menu();
  assert.deepEqual(labels(body.navigation.items), [
    'Column',
    'The page',
    'Outside',
    'Promo',
    'Alone',
  ]);
});
