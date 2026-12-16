const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('./helpers');
const AnalyticsEvent = require('../src/models/AnalyticsEvent');
const Donation = require('../src/models/Donation');
const Form = require('../src/models/Form');
const FormSubmission = require('../src/models/FormSubmission');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// As the site's tracker sends it: text/plain from navigator.sendBeacon.
const track = (event, { agent = BROWSER, headers = {} } = {}) => {
  const call = ctx.request
    .post('/api/track')
    .set('User-Agent', agent)
    .set('Content-Type', 'text/plain');
  for (const [name, value] of Object.entries(headers)) call.set(name, value);
  return call.send(JSON.stringify(event));
};

test('track: stores a page view with a clean path, the referring host and the device', async () => {
  await AnalyticsEvent.deleteMany({});
  await track(
    {
      type: 'pageview',
      path: '/support/donate/?email=a@b.c#top',
      referrer: 'https://www.google.com/search?q=isra',
    },
    { agent: PHONE },
  ).expect(204);

  const [event] = await AnalyticsEvent.find().lean();
  assert.equal(event.type, 'pageview');
  assert.equal(event.path, '/support/donate');
  assert.equal(event.referrer, 'google.com');
  assert.equal(event.device, 'mobile');
  assert.match(event.visitor, /^[0-9a-f]{16}$/);
  assert.equal(event.label, '');
});

test('track: clicks keep their words and target without the query string', async () => {
  await AnalyticsEvent.deleteMany({});
  await track({
    type: 'outbound',
    path: '/university-courses',
    label: '  Apply   now ',
    target: 'https://apply.csu.edu.au/start?ref=isra',
  }).expect(204);
  const [event] = await AnalyticsEvent.find().lean();
  assert.equal(event.label, 'Apply now');
  assert.equal(event.target, 'apply.csu.edu.au/start');
});

test('track: robots, do not track, private screens and other sites are left out', async () => {
  await AnalyticsEvent.deleteMany({});
  const view = { type: 'pageview', path: '/' };
  await track(view, { agent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }).expect(204);
  await track(view, { agent: 'Mozilla/5.0 HeadlessChrome/131.0' }).expect(204);
  await track(view, { headers: { DNT: '1' } }).expect(204);
  await track(view, { headers: { 'Sec-GPC': '1' } }).expect(204);
  await track(view, { headers: { Origin: 'https://spam.example' } }).expect(204);
  for (const path of ['/admin', '/admin/pages', '/donor/receipts', '/cms-preview']) {
    await track({ type: 'pageview', path }).expect(204);
  }
  assert.equal(await AnalyticsEvent.countDocuments(), 0);

  // The site's own origin is counted.
  await track(view, { headers: { Origin: 'http://localhost:3000' } }).expect(204);
  assert.equal(await AnalyticsEvent.countDocuments(), 1);
});

test('track: a broken or unknown event is refused', async () => {
  await ctx.request
    .post('/api/track')
    .set('User-Agent', BROWSER)
    .set('Content-Type', 'text/plain')
    .send('{not json')
    .expect(400);
  await track({ type: 'purchase', path: '/' }).expect(400);
  await track({ type: 'pageview', path: 'no-slash' }).expect(400);
  // JSON bodies work too.
  await ctx.request
    .post('/api/track')
    .set('User-Agent', BROWSER)
    .send({ type: 'pageview', path: '/about' })
    .expect(204);
});

test('analytics stats: visitors, giving funnel and enquiries by group', async () => {
  await Promise.all([
    AnalyticsEvent.deleteMany({}),
    Donation.deleteMany({}),
    Form.deleteMany({}),
    FormSubmission.deleteMany({}),
  ]);
  const at = new Date();
  await AnalyticsEvent.insertMany([
    { type: 'pageview', path: '/', visitor: 'a', device: 'desktop', referrer: 'google.com', at },
    { type: 'pageview', path: '/support/donate', visitor: 'a', device: 'desktop', at },
    { type: 'pageview', path: '/', visitor: 'b', device: 'mobile', at },
    { type: 'pageview', path: '/', visitor: 'c', device: 'mobile', at },
    { type: 'cta', path: '/', label: 'Enrol now', target: '/university-courses', visitor: 'c', at },
    { type: 'download', path: '/research', label: 'Report', target: '/a.pdf', visitor: 'b', at },
  ]);

  const [course, newsletter, eventForm] = await Form.create([
    { key: 'find-a-course', name: 'Find a course' },
    { key: 'newsletter', name: 'Newsletter' },
    { key: 'event-detail', name: 'Event registration' },
  ]);
  // A form's own group wins over the default for its key.
  const school = await Form.create({ key: 'custom-school-form', name: 'Schools', group: 'school' });
  await FormSubmission.create([
    { form: course._id, data: {} },
    { form: course._id, data: {}, read: true },
    { form: newsletter._id, data: {} },
    { form: eventForm._id, data: {}, pagePath: '/events/annual-conference' },
    { form: school._id, data: {} },
  ]);

  const donation = (n, status) => ({
    donor: { name: 'Giver', email: `giver${n}@test.local` },
    items: [],
    total: 5000,
    status,
    stripeSessionId: `cs_analytics_${n}`,
    paidAt: status === 'paid' ? new Date() : null,
  });
  await Donation.create([donation(1, 'paid'), donation(2, 'pending'), donation(3, 'pending')]);

  // Only the analytics permission (or the super admin) opens it.
  await ctx.asFinance.get('/api/admin/analytics/stats').expect(403);
  await ctx.asEditor.get('/api/admin/analytics/stats').expect(403);

  const { body } = await ctx.asAdmin.get('/api/admin/analytics/stats').expect(200);
  const { traffic, clicks, giving, enquiries } = body.stats;

  assert.equal(traffic.visitors, 3);
  assert.equal(traffic.pageviews, 4);
  assert.deepEqual(traffic.topPages[0], { path: '/', pageviews: 3, visitors: 3 });
  assert.deepEqual(traffic.referrers, [{ host: 'google.com', visitors: 1 }]);
  assert.deepEqual(traffic.devices, { mobile: 2, tablet: 0, desktop: 1 });
  assert.equal(traffic.perDay.at(-1).pageviews, 4);

  assert.equal(clicks.cta, 1);
  assert.equal(clicks.download, 1);
  assert.equal(clicks.top.length, 2);

  assert.equal(giving.donatePageVisitors, 1);
  assert.equal(giving.checkouts, 3);
  assert.equal(giving.completed, 1);
  assert.equal(giving.raised, 5000);
  // Paid money per day, today's payment on the last day.
  assert.equal(giving.perDay.at(-1).amount, 5000);
  assert.equal(giving.perDay.length, traffic.perDay.length);

  assert.equal(enquiries.total, 5);
  assert.equal(enquiries.byGroup.study, 2);
  assert.equal(enquiries.byGroup.school, 1);
  assert.equal(enquiries.byGroup.event, 1);
  assert.equal(enquiries.byGroup.newsletter, 1);
  assert.deepEqual(enquiries.eventPages, [{ path: '/events/annual-conference', count: 1 }]);
  // Unread, leaving out newsletter sign ups.
  assert.equal(enquiries.unread, 3);

  // A range before any of it is empty.
  const { body: empty } = await ctx.asAdmin
    .get('/api/admin/analytics/stats?from=2020-01-01&to=2020-01-31')
    .expect(200);
  assert.equal(empty.stats.traffic.visitors, 0);
  assert.equal(empty.stats.traffic.perDay.length, 31);
  assert.equal(empty.stats.enquiries.total, 0);

  await ctx.asAdmin.get('/api/admin/analytics/stats?from=2026-02-01&to=2026-01-01').expect(400);
});

test('pages list: ?sort=updated puts the most recently saved first', async () => {
  const Page = require('../src/models/Page');
  await Page.deleteMany({});
  // By address "a-older" comes first; by last save "b-newer" does.
  const older = await Page.create({ title: 'Older', slug: 'a-older', fullPath: '/a-older' });
  await Page.create({ title: 'Newer', slug: 'b-newer', fullPath: '/b-newer' });
  await Page.updateOne(
    { _id: older._id },
    { $set: { updatedAt: new Date(Date.now() - 86400000) } },
    { timestamps: false },
  );
  const titles = (body) => body.items.map((page) => page.title);
  const recent = await ctx.asAdmin.get('/api/pages?sort=updated&limit=2').expect(200);
  assert.deepEqual(titles(recent.body), ['Newer', 'Older']);
  const byPath = await ctx.asAdmin.get('/api/pages?limit=2').expect(200);
  assert.deepEqual(titles(byPath.body), ['Older', 'Newer']);
});
