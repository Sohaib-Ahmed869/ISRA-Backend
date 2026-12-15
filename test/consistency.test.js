const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('./helpers');
const Page = require('../src/models/Page');
const PageRevision = require('../src/models/PageRevision');
const Redirect = require('../src/models/Redirect');

// The page editor (Puck) and the record tabs (forms, events, courses) change the same site, so
// a change on one side must never leave the other pointing at nothing or overwrite a newer edit.

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const formBlock = (key) => ({ type: 'FormBlock', props: { id: 'FormBlock-1', form: key } });
const featured = (slug) => ({ type: 'FeaturedEvent', props: { id: 'Featured-1', slug } });
const puck = (...content) => ({ content, root: { props: {} }, zones: {} });

async function makePage(title, data, { publish = true } = {}) {
  const res = await ctx.asEditor.post('/api/pages').send({ title, draftData: data }).expect(201);
  if (publish) await ctx.asEditor.post(`/api/pages/${res.body.page.id}/publish`).expect(200);
  return (await ctx.asEditor.get(`/api/pages/${res.body.page.id}`).expect(200)).body.page;
}

test('a form used on a page keeps its key and cannot be deleted', async () => {
  const form = (
    await ctx.asEditor
      .post('/api/admin/forms')
      .send({ name: 'Open Day', fields: [{ name: 'email', type: 'email' }] })
      .expect(201)
  ).body.form;
  assert.equal(form.key, 'open-day');

  // Unused: the key may change.
  const renamed = await ctx.asEditor
    .put(`/api/admin/forms/${form.id}`)
    .send({ key: 'open-days' })
    .expect(200);
  assert.equal(renamed.body.form.key, 'open-days');

  // A design section's layout tree counts as a use too.
  const tree = { t: 'frame', ch: [{ t: 'frame', form: 'open-days' }] };
  await makePage('Open Days', puck({ type: 'DesignSection', props: { id: 'D-1', tree } }));
  const usage = await ctx.asEditor.get(`/api/admin/forms/${form.id}/usage`).expect(200);
  assert.deepEqual(
    usage.body.pages.map((page) => [page.fullPath, page.draft, page.live]),
    [['/open-days', true, true]],
  );

  const locked = await ctx.asEditor
    .put(`/api/admin/forms/${form.id}`)
    .send({ key: 'something-else' })
    .expect(409);
  assert.match(locked.body.error, /Open Days \(\/open-days\)/);
  // Other changes still save.
  await ctx.asEditor.put(`/api/admin/forms/${form.id}`).send({ name: 'Open Day 2027' }).expect(200);
  await ctx.asEditor.delete(`/api/admin/forms/${form.id}`).expect(409);
});

test('the page editor lists forms by name and key, and nothing more', async () => {
  const pagesOnly = await ctx.asAdmin
    .post('/api/admin/roles')
    .send({ name: 'Page builder', permissions: ['pages'] })
    .expect(201);
  const user = await ctx.asAdmin
    .post('/api/admin/users')
    .send({
      name: 'Pat',
      email: 'pat@test.local',
      password: 'long-enough-pw',
      role: pagesOnly.body.role.key,
    })
    .expect(201);
  const asPat = ctx.as({ _id: user.body.user.id });
  const options = await asPat.get('/api/admin/forms/options').expect(200);
  assert.ok(options.body.items.some((item) => item.key === 'open-days' && item.name));
  assert.equal(options.body.items[0].recipients, undefined);
  await asPat.get('/api/admin/forms').expect(403);
  await asPat.post('/api/admin/forms').send({ name: 'Nope' }).expect(403);
});

test('a new event address redirects the old one and moves Featured event blocks', async () => {
  const event = (
    await ctx.asEditor
      .post('/api/admin/events')
      .send({ title: 'Quran Night', startAt: '2027-03-01T08:00:00.000Z', status: 'published' })
      .expect(201)
  ).body.event;
  const page = await makePage('Whats Coming', puck(featured('quran-night')));

  await ctx.asEditor
    .put(`/api/admin/events/${event.id}`)
    .send({ slug: 'quran-night-2027' })
    .expect(200);

  const redirect = await Redirect.findOne({ from: '/events/quran-night' }).lean();
  assert.equal(redirect.to, '/events/quran-night-2027');
  const stored = await Page.findById(page.id).lean();
  assert.equal(stored.draftData.content[0].props.slug, 'quran-night-2027');
  assert.equal(stored.publishedData.content[0].props.slug, 'quran-night-2027');
});

test('a published course that moves keeps its old address working', async () => {
  const course = (
    await ctx.asEditor
      .post('/api/admin/courses')
      .send({ title: 'Diploma of Arabic', level: 'Undergraduate', status: 'published' })
      .expect(201)
  ).body.course;
  assert.equal(course.pagePath, '/study/undergraduate-courses/diploma-of-arabic');
  await ctx.asEditor
    .put(`/api/admin/courses/${course.id}`)
    .send({ pagePath: '/study/arabic-diploma' })
    .expect(200);
  const redirect = await Redirect.findOne({ from: course.pagePath }).lean();
  assert.equal(redirect.to, '/study/arabic-diploma');
});

test('a page at a course address is marked as shown by the course', async () => {
  await ctx.asEditor
    .post('/api/admin/courses')
    .send({ title: 'Cert IV', level: 'Undergraduate', status: 'published', pagePath: '/cert-iv' })
    .expect(201);
  const page = await makePage('Cert IV', puck(), { publish: false });
  assert.equal(page.fullPath, '/cert-iv');
  assert.equal(page.shownByCourse.title, 'Cert IV');
  const list = await ctx.asEditor.get('/api/pages?search=cert').expect(200);
  assert.equal(list.body.items[0].shownByCourse.title, 'Cert IV');
});

test('a save over a newer version is a conflict unless forced', async () => {
  const page = await makePage('Shared Page', puck(formBlock('open-days')), { publish: false });
  const first = await ctx.asEditor
    .put(`/api/pages/${page.id}`)
    .send({ draftData: puck(), baseUpdatedAt: page.updatedAt })
    .expect(200);

  // A second tab still holds the first copy.
  const stale = await ctx.asAdmin
    .put(`/api/pages/${page.id}`)
    .send({ draftData: puck(formBlock('x')), baseUpdatedAt: page.updatedAt })
    .expect(409);
  assert.equal(stale.body.conflict.updatedBy, 'Eddie Editor');
  assert.ok(stale.body.conflict.updatedAt);

  // With the current copy, or forced, it saves.
  await ctx.asAdmin
    .put(`/api/pages/${page.id}`)
    .send({ title: 'Shared Page', baseUpdatedAt: first.body.page.updatedAt })
    .expect(200);
  await ctx.asAdmin
    .put(`/api/pages/${page.id}`)
    .send({ draftData: puck(), baseUpdatedAt: page.updatedAt, force: true })
    .expect(200);
});

test('unpublished changes ignore what blocks load from records', async () => {
  const page = await makePage('Course List', puck({ type: 'CourseRows', props: { id: 'C-1' } }));
  assert.equal(page.draftChanged, false);

  // The editor filled in the course list: not a change of the page.
  const loaded = puck({ type: 'CourseRows', props: { id: 'C-1', courses: [{ title: 'A' }] } });
  const same = await ctx.asEditor
    .put(`/api/pages/${page.id}`)
    .send({ draftData: loaded })
    .expect(200);
  assert.equal(same.body.page.draftChanged, false);

  const edited = puck({ type: 'CourseRows', props: { id: 'C-1', heading: 'New' } });
  const changed = await ctx.asEditor
    .put(`/api/pages/${page.id}`)
    .send({ draftData: edited })
    .expect(200);
  assert.equal(changed.body.page.draftChanged, true);
  const list = await ctx.asEditor.get('/api/pages?search=course list').expect(200);
  assert.equal(list.body.items[0].draftChanged, true);

  await ctx.asEditor
    .post(`/api/pages/${page.id}/publish`)
    .send({ label: 'New heading' })
    .expect(200);
  const after = (await ctx.asEditor.get(`/api/pages/${page.id}`).expect(200)).body.page;
  assert.equal(after.draftChanged, false);
});

test('restore and revert keep the draft they replace as a backup', async () => {
  const page = await makePage('History Page', puck(formBlock('v1')));
  await ctx.asEditor
    .put(`/api/pages/${page.id}`)
    .send({ draftData: puck(formBlock('v2')) })
    .expect(200);

  const revisions = await ctx.asEditor.get(`/api/pages/${page.id}/revisions`).expect(200);
  assert.deepEqual(
    revisions.body.items.map((item) => item.kind),
    ['published'],
  );
  const one = await ctx.asEditor
    .get(`/api/pages/${page.id}/revisions/${revisions.body.items[0].id}`)
    .expect(200);
  assert.equal(one.body.revision.data.content[0].props.form, 'v1');

  // Restoring v1 keeps the unpublished v2 draft as a backup.
  const restored = await ctx.asEditor
    .post(`/api/pages/${page.id}/revisions/${revisions.body.items[0].id}/restore`)
    .expect(200);
  assert.equal(restored.body.page.draftData.content[0].props.form, 'v1');
  const backups = await PageRevision.find({ page: page.id, kind: 'backup' }).lean();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].data.content[0].props.form, 'v2');
  assert.match(backups[0].label, /^Draft before restoring/);

  // Revert: start again from the live page.
  await ctx.asEditor
    .put(`/api/pages/${page.id}`)
    .send({ draftData: puck(formBlock('v3')) })
    .expect(200);
  const reverted = await ctx.asEditor.post(`/api/pages/${page.id}/revert`).expect(200);
  assert.equal(reverted.body.page.draftData.content[0].props.form, 'v1');
  assert.equal(reverted.body.page.draftChanged, false);
  assert.equal(await PageRevision.countDocuments({ page: page.id, kind: 'backup' }), 2);

  const hidden = await makePage('Never Live', puck(), { publish: false });
  await ctx.asEditor.post(`/api/pages/${hidden.id}/revert`).expect(409);
});

test('a record layout page cannot be deleted, hidden or moved', async () => {
  const study = await makePage('Study', puck());
  const res = await ctx.asEditor
    .post('/api/pages')
    .send({ title: 'Course Detail', parent: study.id })
    .expect(201);
  const layout = res.body.page;
  assert.equal(layout.fullPath, '/study/course-detail');
  assert.equal(layout.template, 'course');
  await ctx.asEditor.post(`/api/pages/${layout.id}/publish`).expect(200);

  const del = await ctx.asEditor.delete(`/api/pages/${layout.id}`).expect(409);
  assert.match(del.body.error, /every course page/);
  await ctx.asEditor.post(`/api/pages/${layout.id}/unpublish`).expect(409);
  await ctx.asEditor.put(`/api/pages/${layout.id}`).send({ slug: 'other' }).expect(409);
  await ctx.asEditor.put(`/api/pages/${layout.id}`).send({ parent: null }).expect(409);
  // Its content still saves and publishes.
  await ctx.asEditor
    .put(`/api/pages/${layout.id}`)
    .send({ draftData: puck(), slug: 'course-detail' })
    .expect(200);
});
