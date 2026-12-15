const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, stubFetch } = require('./helpers');
const sharp = require('sharp');
const { setS3Client } = require('../src/config/s3');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const DAY = 24 * 60 * 60 * 1000;
const fromNow = (days) => new Date(Date.now() + days * DAY).toISOString();
const titles = (res) => res.body.items.map((item) => item.title);

// ---------------------------------------------------------------------------------------------
// Events and categories
// ---------------------------------------------------------------------------------------------

let talks;
let youth;

test('event categories: admin CRUD and public list in order', async () => {
  const a = await ctx.asEditor
    .post('/api/admin/event-categories')
    .send({ name: 'Youth', order: 2 })
    .expect(201);
  const b = await ctx.asEditor
    .post('/api/admin/event-categories')
    .send({ name: 'Lectures & Talks', order: 1 })
    .expect(201);
  youth = a.body.category;
  talks = b.body.category;
  assert.equal(talks.slug, 'lectures-and-talks');

  const list = await ctx.request.get('/api/event-categories').expect(200);
  assert.deepEqual(
    list.body.items.map((item) => item.slug),
    ['lectures-and-talks', 'youth'],
  );

  const renamed = await ctx.asEditor
    .put(`/api/admin/event-categories/${youth.id}`)
    .send({ name: 'Youth programs' })
    .expect(200);
  assert.equal(renamed.body.category.name, 'Youth programs');
  assert.equal(renamed.body.category.slug, 'youth');
});

test('events: create, validation and unique slugs', async () => {
  const fixed = Date.UTC(2031, 4, 10, 9);
  const seed = [
    { title: 'Sydney Talk', startAt: fromNow(5), location: 'sydney', category: talks.id },
    {
      title: 'Melbourne Youth Camp',
      startAt: fromNow(10),
      location: 'melbourne',
      category: youth.id,
      featured: true,
    },
    { title: 'Online Seminar', startAt: fromNow(-10), location: 'online', category: talks.id },
    { title: 'Long Conference', startAt: fromNow(-2), endAt: fromNow(2), location: 'sydney' },
    { title: 'May Lecture', startAt: new Date(fixed).toISOString(), location: 'online' },
    { title: 'Hidden Draft', startAt: fromNow(3), status: 'draft' },
  ];
  for (const event of seed) {
    const res = await ctx.asEditor
      .post('/api/admin/events')
      .send({ status: 'published', summary: `${event.title} summary`, ...event })
      .expect(201);
    assert.equal(typeof res.body.event.id, 'string');
  }

  const twin = await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Sydney Talk', startAt: fromNow(40) })
    .expect(201);
  assert.equal(twin.body.event.slug, 'sydney-talk-2');
  assert.equal(twin.body.event.status, 'draft');
  await ctx.asEditor.delete(`/api/admin/events/${twin.body.event.id}`).expect(200);

  await ctx.asEditor.post('/api/admin/events').send({ title: 'No date' }).expect(400);
  await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Bad place', startAt: fromNow(1), location: 'perth' })
    .expect(400);
  await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Bad category', startAt: fromNow(1), category: '64b000000000000000000000' })
    .expect(400);
});

test('events: when=upcoming|past', async () => {
  const upcoming = await ctx.request.get('/api/events?when=upcoming').expect(200);
  // Soonest first; an event that has started but not ended is still upcoming; drafts are hidden.
  assert.deepEqual(titles(upcoming), [
    'Long Conference',
    'Sydney Talk',
    'Melbourne Youth Camp',
    'May Lecture',
  ]);
  assert.equal(upcoming.body.total, 4);
  assert.equal(upcoming.body.items[0].body, undefined);
  assert.deepEqual(upcoming.body.items[1].category, {
    id: talks.id,
    name: 'Lectures & Talks',
    slug: 'lectures-and-talks',
  });

  const past = await ctx.request.get('/api/events?when=past').expect(200);
  assert.deepEqual(titles(past), ['Online Seminar']);
});

test('events: location, category, month, featured and pagination', async () => {
  const sydney = await ctx.request.get('/api/events?location=sydney').expect(200);
  assert.deepEqual(titles(sydney).sort(), ['Long Conference', 'Sydney Talk']);

  const bySlug = await ctx.request.get('/api/events?category=lectures-and-talks').expect(200);
  assert.deepEqual(titles(bySlug).sort(), ['Online Seminar', 'Sydney Talk']);
  const byId = await ctx.request.get(`/api/events?category=${youth.id}`).expect(200);
  assert.deepEqual(titles(byId), ['Melbourne Youth Camp']);
  const unknown = await ctx.request.get('/api/events?category=nope').expect(200);
  assert.equal(unknown.body.total, 0);

  const may = await ctx.request.get('/api/events?month=2031-05').expect(200);
  assert.deepEqual(titles(may), ['May Lecture']);
  const june = await ctx.request.get('/api/events?month=2031-06').expect(200);
  assert.equal(june.body.total, 0);
  await ctx.request.get('/api/events?month=May').expect(400);

  const combined = await ctx.request
    .get('/api/events?when=upcoming&location=melbourne&featured=true')
    .expect(200);
  assert.deepEqual(titles(combined), ['Melbourne Youth Camp']);

  const pageOne = await ctx.request.get('/api/events?when=upcoming&limit=3').expect(200);
  assert.equal(pageOne.body.items.length, 3);
  assert.equal(pageOne.body.total, 4);
  assert.equal(pageOne.body.page, 1);
  assert.equal(pageOne.body.pages, 2);
  const pageTwo = await ctx.request.get('/api/events?when=upcoming&limit=3&page=2').expect(200);
  assert.deepEqual(titles(pageTwo), ['May Lecture']);
  assert.equal(pageTwo.body.page, 2);
});

test('events: detail by slug, admin list, update and delete', async () => {
  const detail = await ctx.request.get('/api/events/sydney-talk').expect(200);
  assert.equal(detail.body.event.title, 'Sydney Talk');
  assert.equal(detail.body.event.category.slug, 'lectures-and-talks');
  assert.equal(detail.body.event.seo.noindex, false);
  await ctx.request.get('/api/events/hidden-draft').expect(404);

  const admin = await ctx.asEditor.get('/api/admin/events').expect(200);
  assert.equal(admin.body.total, 6);
  const drafts = await ctx.asEditor.get('/api/admin/events?status=draft').expect(200);
  assert.deepEqual(titles(drafts), ['Hidden Draft']);
  const draft = drafts.body.items[0];

  const published = await ctx.asEditor
    .put(`/api/admin/events/${draft.id}`)
    .send({ status: 'published', title: 'Now Visible', endAt: '' })
    .expect(200);
  assert.equal(published.body.event.slug, 'hidden-draft');
  assert.equal(published.body.event.endAt, null);
  await ctx.request.get('/api/events/hidden-draft').expect(200);

  await ctx.asEditor.delete(`/api/admin/events/${draft.id}`).expect(200);
  await ctx.request.get('/api/events/hidden-draft').expect(404);
  await ctx.asEditor.get(`/api/admin/events/${draft.id}`).expect(404);
});

test('events: audience and speakers are saved, listed and searchable', async () => {
  const created = await ctx.asEditor
    .post('/api/admin/events')
    .send({
      title: 'Audience Talk',
      startAt: '2031-05-01T08:00:00Z',
      status: 'published',
      audience: ['Women', ' Youth '],
      speakers: ['Dr Amina Karim'],
    })
    .expect(201);
  assert.deepEqual(created.body.event.audience, ['Women', 'Youth']);
  assert.deepEqual(created.body.event.speakers, ['Dr Amina Karim']);
  const found = await ctx.request.get('/api/events?search=Amina').expect(200);
  assert.deepEqual(titles(found), ['Audience Talk']);
  await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Bad', startAt: '2031-05-01T08:00:00Z', audience: [''] })
    .expect(400);
  await ctx.asEditor.delete(`/api/admin/events/${created.body.event.id}`).expect(200);
});

test('events: the event page fields are saved and shown on the event', async () => {
  const fields = {
    speakersIntro: 'Three voices, one evening.',
    whoFor: 'Everyone. No prior knowledge needed.',
    howToTakePart: 'Register below.',
    joiningIn: 'Doors open at 6 pm.',
    accessibility: 'Step-free entry.',
    registrationHeading: 'Registration is open.',
    registrationText: 'Leave your details and we will confirm your place.',
    whenNote: 'Closes Monday 14 September, 11:55pm.',
    reminderOption: 'Send me the Friday reminder.',
    cardLabel: 'Annual Conference',
  };
  const created = await ctx.asEditor
    .post('/api/admin/events')
    .send({
      title: 'Page Fields Talk',
      startAt: '2031-06-01T08:00:00Z',
      status: 'published',
      ...fields,
    })
    .expect(201);
  const detail = await ctx.request.get(`/api/events/${created.body.event.slug}`).expect(200);
  for (const [key, value] of Object.entries(fields)) assert.equal(detail.body.event[key], value);
  const noted = await ctx.asEditor
    .put(`/api/admin/events/${created.body.event.id}`)
    .send({ speakers: ['Dr Amina Karim'], speakerNotes: ['Opens the evening.'] })
    .expect(200);
  assert.deepEqual(noted.body.event.speakerNotes, ['Opens the evening.']);
  await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Too Long', startAt: '2031-06-01T08:00:00Z', whoFor: 'x'.repeat(601) })
    .expect(400);
  await ctx.asEditor.delete(`/api/admin/events/${created.body.event.id}`).expect(200);
});

test('deleting a category clears it from its events', async () => {
  await ctx.asEditor.delete(`/api/admin/event-categories/${youth.id}`).expect(200);
  const detail = await ctx.request.get('/api/events/melbourne-youth-camp').expect(200);
  assert.equal(detail.body.event.category, null);
});

// ---------------------------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------------------------

test('articles: types, categories, drafts, pagination and detail', async () => {
  const seed = [
    {
      title: 'Faith in Australia',
      type: 'article',
      categories: ['Society'],
      publishedAt: fromNow(-3),
    },
    {
      title: 'Reading the Quran',
      type: 'article',
      categories: ['Quran'],
      publishedAt: fromNow(-2),
    },
    {
      title: 'Annual Research Report',
      type: 'publication',
      categories: ['Society'],
      pdf: 'https://cdn.test/report.pdf',
      publishedAt: fromNow(-1),
    },
    { title: 'Journal of Islamic Studies', type: 'journal', publishedAt: fromNow(-4) },
    { title: 'Scheduled Piece', type: 'article', publishedAt: fromNow(5) },
    { title: 'Unpublished Piece', type: 'article', publishedAt: null },
  ];
  for (const article of seed) {
    await ctx.asEditor
      .post('/api/admin/articles')
      .send({
        excerpt: `${article.title} excerpt`,
        body: '<p>Body</p>',
        authors: ['Dr A'],
        ...article,
      })
      .expect(201);
  }

  const all = await ctx.request.get('/api/articles').expect(200);
  assert.deepEqual(titles(all), [
    'Annual Research Report',
    'Reading the Quran',
    'Faith in Australia',
    'Journal of Islamic Studies',
  ]);
  assert.equal(all.body.items[0].body, undefined);

  const articles = await ctx.request.get('/api/articles?type=article').expect(200);
  assert.deepEqual(titles(articles), ['Reading the Quran', 'Faith in Australia']);
  const pubs = await ctx.request.get('/api/articles?type=publication,journal').expect(200);
  assert.deepEqual(titles(pubs), ['Annual Research Report', 'Journal of Islamic Studies']);
  const society = await ctx.request.get('/api/articles?category=society').expect(200);
  assert.deepEqual(titles(society), ['Annual Research Report', 'Faith in Australia']);
  const mixed = await ctx.request.get('/api/articles?type=article&category=Society').expect(200);
  assert.deepEqual(titles(mixed), ['Faith in Australia']);

  const paged = await ctx.request.get('/api/articles?limit=3&page=2').expect(200);
  assert.deepEqual(titles(paged), ['Journal of Islamic Studies']);
  assert.equal(paged.body.pages, 2);

  const detail = await ctx.request.get('/api/articles/annual-research-report').expect(200);
  assert.equal(detail.body.article.pdf, 'https://cdn.test/report.pdf');
  assert.equal(detail.body.article.body, '<p>Body</p>');
  assert.deepEqual(detail.body.article.authors, ['Dr A']);
  await ctx.request.get('/api/articles/scheduled-piece').expect(404);
  await ctx.request.get('/api/articles/unpublished-piece').expect(404);

  // Admin sees everything, and publishing a draft makes it public.
  const admin = await ctx.asEditor.get('/api/admin/articles?search=unpublished').expect(200);
  assert.equal(admin.body.total, 1);
  await ctx.asEditor
    .put(`/api/admin/articles/${admin.body.items[0].id}`)
    .send({ publishedAt: fromNow(-1) })
    .expect(200);
  await ctx.request.get('/api/articles/unpublished-piece').expect(200);
});

// ---------------------------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------------------------

test('publications: the publication page fields are saved and shown', async () => {
  const fields = {
    kind: 'Research report',
    pages: 64,
    findings: ['Four in ten were passed over.', 'Reporting is rare.'],
    whyAsked: 'National data says nothing about causes.',
    whoStudied: '1,200 workers.',
    limits: 'It cannot show intent.',
  };
  const created = await ctx.asEditor
    .post('/api/admin/articles')
    .send({ type: 'publication', title: 'Page Fields Report', ...fields })
    .expect(201);
  const detail = await ctx.request.get(`/api/articles/${created.body.article.slug}`).expect(200);
  for (const [key, value] of Object.entries(fields)) {
    assert.deepEqual(detail.body.article[key], value);
  }
  const cleared = await ctx.asEditor
    .put(`/api/admin/articles/${created.body.article.id}`)
    .send({ pages: '' })
    .expect(200);
  assert.equal(cleared.body.article.pages, null);
  await ctx.asEditor
    .post('/api/admin/articles')
    .send({ title: 'Too Many', findings: Array.from({ length: 13 }, () => 'x') })
    .expect(400);
  await ctx.asEditor.delete(`/api/admin/articles/${created.body.article.id}`).expect(200);
});

test('courses: filters by kind, level, mode and location', async () => {
  const seed = [
    {
      title: 'Bachelor of Islamic Studies',
      kind: 'university',
      level: 'Undergraduate',
      studyMode: 'Online',
      location: 'Sydney',
      discipline: 'Islamic Studies',
      pagePath: '/study/bachelor-of-islamic-studies',
      order: 1,
    },
    {
      title: 'Master of Islamic Studies',
      kind: 'university',
      level: 'Postgraduate',
      studyMode: 'On campus',
      location: 'Melbourne',
      discipline: 'Islamic Studies',
      order: 2,
    },
    {
      title: 'Graduate Diploma of Classical Arabic',
      kind: 'university',
      level: 'Postgraduate',
      studyMode: 'Online',
      location: 'Sydney',
      discipline: 'Arabic',
      order: 3,
    },
    {
      title: 'Tajwid for Beginners',
      kind: 'program',
      level: 'Beginner',
      studyMode: 'On campus',
      location: 'Sydney',
      audience: 'Adults',
      order: 4,
    },
  ];
  for (const course of seed) {
    await ctx.asEditor.post('/api/admin/courses').send(course).expect(201);
  }

  const all = await ctx.request.get('/api/courses').expect(200);
  assert.equal(all.body.total, 4);
  assert.equal(all.body.items[0].title, 'Bachelor of Islamic Studies');
  assert.equal(all.body.items[0].slug, 'bachelor-of-islamic-studies');

  const uni = await ctx.request.get('/api/courses?kind=university').expect(200);
  assert.equal(uni.body.total, 3);
  const postgrad = await ctx.request.get('/api/courses?level=postgraduate').expect(200);
  assert.deepEqual(titles(postgrad), [
    'Master of Islamic Studies',
    'Graduate Diploma of Classical Arabic',
  ]);
  const online = await ctx.request.get('/api/courses?mode=online').expect(200);
  assert.equal(online.body.total, 2);
  const combined = await ctx.request
    .get('/api/courses?kind=university&level=Postgraduate&mode=Online&location=Sydney')
    .expect(200);
  assert.deepEqual(titles(combined), ['Graduate Diploma of Classical Arabic']);
  const programs = await ctx.request.get('/api/courses?kind=program&location=sydney').expect(200);
  assert.deepEqual(titles(programs), ['Tajwid for Beginners']);

  const detail = await ctx.request.get('/api/courses/tajwid-for-beginners').expect(200);
  assert.equal(detail.body.course.audience, 'Adults');

  const search = await ctx.request.get('/api/search?q=arabic').expect(200);
  assert.deepEqual(
    search.body.items.map((item) => [item.type, item.title]),
    [['course', 'Graduate Diploma of Classical Arabic']],
  );
});

test('courses: the closing section fields are saved, shown and cleared', async () => {
  const closing = {
    closingHeading: 'Take time to understand the language more deeply',
    closingText: 'Talk to us about your Arabic learning.',
    closingImage: '/media/f/closing.webp',
  };
  const created = await ctx.asEditor
    .post('/api/admin/courses')
    .send({ title: 'Closing Section Course', status: 'published', ...closing })
    .expect(201);
  const detail = await ctx.request.get('/api/courses/closing-section-course').expect(200);
  for (const [key, value] of Object.entries(closing)) {
    assert.equal(detail.body.course[key], value);
  }
  const cleared = await ctx.asEditor
    .put(`/api/admin/courses/${created.body.course.id}`)
    .send({ closingHeading: '' })
    .expect(200);
  assert.equal(cleared.body.course.closingHeading, '');
  assert.equal(cleared.body.course.closingText, closing.closingText);
  const plain = await ctx.asEditor
    .post('/api/admin/courses')
    .send({ title: 'No Closing Course', status: 'published' })
    .expect(201);
  assert.equal(plain.body.course.closingHeading, '');
  for (const course of [created, plain]) {
    await ctx.asEditor.delete(`/api/admin/courses/${course.body.course.id}`).expect(200);
  }
});

test('courses: a section keeps its label, heading, picture and designed parts', async () => {
  const section = {
    title: 'Overview',
    label: 'Why this course',
    heading: 'Build the foundations.',
    intro: '<p>A first step.</p><script>alert(1)</script>',
    image: '/media/f/overview.webp',
    parts: [
      {
        design: 'features',
        items: [
          { title: 'Broad foundation', text: 'An overview.' },
          { title: '', text: '', image: '' },
        ],
      },
      { design: 'buttons', buttons: [{ label: 'Apply', url: '/apply' }, { label: '' }] },
      { design: 'text', heading: '', text: '' },
    ],
  };
  const created = await ctx.asEditor
    .post('/api/admin/courses')
    .send({ title: 'Parts Course', status: 'published', sections: [section] })
    .expect(201);
  const [saved] = (await ctx.request.get('/api/courses/parts-course').expect(200)).body.course
    .sections;
  assert.equal(saved.label, 'Why this course');
  assert.equal(saved.heading, 'Build the foundations.');
  assert.equal(saved.image, '/media/f/overview.webp');
  assert.ok(!saved.intro.includes('script'));
  // Empty parts, list entries and buttons are dropped.
  assert.deepEqual(
    saved.parts.map((part) => [part.design, part.items.length, part.buttons.length]),
    [
      ['features', 1, 0],
      ['buttons', 0, 1],
    ],
  );
  await ctx.asEditor
    .put(`/api/admin/courses/${created.body.course.id}`)
    .send({ sections: [{ ...section, parts: [{ design: 'banner' }] }] })
    .expect(400);
  await ctx.asEditor.delete(`/api/admin/courses/${created.body.course.id}`).expect(200);
});

// ---------------------------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------------------------

test('people: CRUD and group filter in order', async () => {
  const seed = [
    { name: 'Zed Board', group: 'board', role: 'Chair', order: 2 },
    { name: 'Amy Board', group: 'board', role: 'Treasurer', order: 1 },
    { name: 'Sam Staff', group: 'staff', role: 'Registrar' },
  ];
  const ids = [];
  for (const person of seed) {
    const res = await ctx.asEditor.post('/api/admin/people').send(person).expect(201);
    ids.push(res.body.person.id);
  }

  const board = await ctx.request.get('/api/people?group=board').expect(200);
  assert.deepEqual(
    board.body.items.map((item) => item.name),
    ['Amy Board', 'Zed Board'],
  );
  assert.equal(board.body.total, 2);
  const all = await ctx.request.get('/api/people').expect(200);
  assert.equal(all.body.total, 3);

  const updated = await ctx.asEditor
    .put(`/api/admin/people/${ids[2]}`)
    .send({ shortBio: 'Keeps the records.' })
    .expect(200);
  assert.equal(updated.body.person.shortBio, 'Keeps the records.');
  assert.equal(updated.body.person.name, 'Sam Staff');

  await ctx.asEditor.post('/api/admin/people').send({ name: 'X', group: 'alumni' }).expect(400);
  await ctx.asEditor.delete(`/api/admin/people/${ids[2]}`).expect(200);
  const after = await ctx.request.get('/api/people').expect(200);
  assert.equal(after.body.total, 2);
});

test('people: what a researcher teaches is saved, trimmed and searchable', async () => {
  const created = await ctx.asEditor
    .post('/api/admin/people')
    .send({ name: 'Dr Teach', group: 'research', role: 'Islamic law', teaches: [' Fiqh ', 'Usul'] })
    .expect(201);
  assert.deepEqual(created.body.person.teaches, ['Fiqh', 'Usul']);
  const found = await ctx.request.get('/api/people?group=research&search=usul').expect(200);
  assert.deepEqual(
    found.body.items.map((item) => item.name),
    ['Dr Teach'],
  );
  await ctx.asEditor
    .post('/api/admin/people')
    .send({ name: 'Bad', teaches: [''] })
    .expect(400);
  await ctx.asEditor.delete(`/api/admin/people/${created.body.person.id}`).expect(200);
});

// ---------------------------------------------------------------------------------------------
// Search and sitemap across record types
// ---------------------------------------------------------------------------------------------

test('search returns events and articles with their public paths', async () => {
  const res = await ctx.request.get('/api/search?q=research').expect(200);
  assert.deepEqual(res.body.items, [
    {
      type: 'article',
      title: 'Annual Research Report',
      path: '/research/publications/annual-research-report',
      summary: 'Annual Research Report excerpt',
    },
  ]);

  const events = await ctx.request.get('/api/search?q=seminar').expect(200);
  assert.deepEqual(events.body.items, [
    {
      type: 'event',
      title: 'Online Seminar',
      path: '/events/online-seminar',
      summary: 'Online Seminar summary',
    },
  ]);
});

test('sitemap maps events, articles, publications and journals to their paths', async () => {
  const res = await ctx.request.get('/api/sitemap').expect(200);
  const paths = res.body.items.map((item) => item.path);
  for (const expected of [
    '/events/sydney-talk',
    '/research/articles/faith-in-australia',
    '/research/publications/annual-research-report',
    '/research/publications/journal-of-islamic-studies',
  ]) {
    assert.ok(paths.includes(expected), `missing ${expected}`);
  }
  assert.ok(!paths.includes('/research/articles/scheduled-piece'));
  assert.ok(res.body.items.every((item) => item.updatedAt));
});

// ---------------------------------------------------------------------------------------------
// Navigation and settings
// ---------------------------------------------------------------------------------------------

test('navigation: empty until saved, then stored as a full item tree', async () => {
  const empty = await ctx.request.get('/api/navigation/header').expect(200);
  assert.deepEqual(empty.body, { navigation: { key: 'header', items: [] } });
  await ctx.request.get('/api/navigation/sidebar').expect(404);

  const saved = await ctx.asAdmin
    .put('/api/admin/navigation/header')
    .send({
      items: [
        {
          label: 'Study',
          url: '/study',
          image: 'https://cdn.test/study.jpg',
          cta: { label: 'Find a course', url: '/study/find-a-course' },
          description: 'Courses',
          children: [{ label: 'Undergraduate', url: '/study/undergraduate' }],
        },
      ],
    })
    .expect(200);
  const expected = {
    key: 'header',
    items: [
      {
        label: 'Study',
        url: '/study',
        children: [
          {
            label: 'Undergraduate',
            url: '/study/undergraduate',
            children: [],
            image: '',
            cta: { label: '', url: '' },
            description: '',
          },
        ],
        image: 'https://cdn.test/study.jpg',
        cta: { label: 'Find a course', url: '/study/find-a-course' },
        description: 'Courses',
      },
    ],
  };
  assert.deepEqual(saved.body.navigation, expected);

  const read = await ctx.request.get('/api/navigation/header').expect(200);
  assert.deepEqual(read.body.navigation, expected);
  const footer = await ctx.request.get('/api/navigation/footer').expect(200);
  assert.deepEqual(footer.body.navigation.items, []);

  await ctx.asAdmin
    .put('/api/admin/navigation/header')
    .send({ items: [{ url: '/x' }] })
    .expect(400);
  await ctx.asAdmin.put('/api/admin/navigation/nope').send({ items: [] }).expect(404);
});

test('settings: created with defaults on first read, admin update, public copy is safe', async () => {
  const first = await ctx.request.get('/api/settings').expect(200);
  const settings = first.body.settings;
  assert.deepEqual(settings.announcement, { enabled: false, text: '', linkLabel: '', linkUrl: '' });
  assert.deepEqual(settings.campuses, []);
  assert.deepEqual(settings.socials, []);
  assert.deepEqual(settings.utilityLinks, []);
  assert.equal(settings.footerNote, '');
  assert.equal(settings.newsletterHeading, '');
  assert.equal(settings.defaultNotificationEmail, undefined);
  assert.equal(settings.emailFromName, undefined);

  const saved = await ctx.asAdmin
    .put('/api/admin/settings')
    .send({
      logo: 'https://cdn.test/logo.svg',
      announcement: {
        enabled: true,
        text: 'Enrolments open',
        linkLabel: 'Apply',
        linkUrl: '/apply',
      },
      campuses: [
        {
          name: 'Sydney',
          address: '1 Test St',
          email: 's@test.local',
          phone: '02',
          mapUrl: 'https://maps.test/s',
        },
      ],
      socials: [{ platform: 'facebook', url: 'https://facebook.test/isra' }],
      utilityLinks: [{ label: 'Donate', url: '/support' }],
      footerNote: 'Note',
      newsletterHeading: 'Stay in touch',
      ga4Id: 'G-TEST',
      defaultNotificationEmail: 'office@test.local',
      emailFromName: 'ISRA Test',
    })
    .expect(200);
  assert.equal(saved.body.settings.defaultNotificationEmail, 'office@test.local');
  assert.equal(saved.body.settings.emailFromName, 'ISRA Test');

  const pub = await ctx.request.get('/api/settings').expect(200);
  assert.equal(pub.body.settings.logo, 'https://cdn.test/logo.svg');
  assert.deepEqual(pub.body.settings.announcement, {
    enabled: true,
    text: 'Enrolments open',
    linkLabel: 'Apply',
    linkUrl: '/apply',
  });
  assert.deepEqual(pub.body.settings.campuses, [
    {
      name: 'Sydney',
      address: '1 Test St',
      email: 's@test.local',
      phone: '02',
      mapUrl: 'https://maps.test/s',
    },
  ]);
  assert.deepEqual(pub.body.settings.socials, [
    { platform: 'facebook', url: 'https://facebook.test/isra' },
  ]);
  assert.equal(pub.body.settings.ga4Id, 'G-TEST');
  assert.equal(pub.body.settings.defaultNotificationEmail, undefined);

  // A partial update leaves the other fields alone.
  await ctx.asAdmin.put('/api/admin/settings').send({ footerNote: 'Changed' }).expect(200);
  const admin = await ctx.asAdmin.get('/api/admin/settings').expect(200);
  assert.equal(admin.body.settings.footerNote, 'Changed');
  assert.equal(admin.body.settings.newsletterHeading, 'Stay in touch');
  assert.equal(admin.body.settings.campuses.length, 1);

  await ctx.asAdmin
    .put('/api/admin/settings')
    .send({ defaultNotificationEmail: 'nope' })
    .expect(400);
});

// ---------------------------------------------------------------------------------------------
// Redirects
// ---------------------------------------------------------------------------------------------

test('redirects: admin CRUD, public list and hit counter', async () => {
  const created = await ctx.asAdmin
    .post('/api/admin/redirects')
    .send({ from: 'old-page/', to: '/new-page', statusCode: 302 })
    .expect(201);
  const redirect = created.body.redirect;
  assert.equal(redirect.from, '/old-page');
  assert.equal(redirect.statusCode, 302);
  assert.equal(redirect.hits, 0);

  const external = await ctx.asAdmin
    .post('/api/admin/redirects')
    .send({ from: '/moodle', to: 'https://learn.test/login' })
    .expect(201);
  assert.equal(external.body.redirect.to, 'https://learn.test/login');
  assert.equal(external.body.redirect.statusCode, 301);

  await ctx.asAdmin.post('/api/admin/redirects').send({ from: '/old-page', to: '/x' }).expect(409);
  await ctx.asAdmin.post('/api/admin/redirects').send({ from: '/same', to: '/same' }).expect(400);
  await ctx.asAdmin
    .post('/api/admin/redirects')
    .send({ from: '/a', to: '/b', statusCode: 307 })
    .expect(400);

  const pub = await ctx.request.get('/api/redirects').expect(200);
  assert.deepEqual(pub.body.items, [
    { from: '/moodle', to: 'https://learn.test/login', statusCode: 301 },
    { from: '/old-page', to: '/new-page', statusCode: 302 },
  ]);

  await ctx.request.post('/api/redirects/hit').send({ from: '/old-page' }).expect(200);
  const updated = await ctx.asAdmin
    .put(`/api/admin/redirects/${redirect.id}`)
    .send({ to: '/newer-page', statusCode: 301 })
    .expect(200);
  assert.equal(updated.body.redirect.to, '/newer-page');
  assert.equal(updated.body.redirect.hits, 1);

  const list = await ctx.asAdmin.get('/api/admin/redirects?search=moodle').expect(200);
  assert.equal(list.body.total, 1);
  await ctx.asAdmin.delete(`/api/admin/redirects/${redirect.id}`).expect(200);
  const after = await ctx.request.get('/api/redirects').expect(200);
  assert.equal(after.body.items.length, 1);
});

// ---------------------------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------------------------

const AWS_TEST_ENV = {
  AWS_ACCESS_KEY_ID: 'AKIATESTONLY',
  AWS_SECRET_ACCESS_KEY: 'test-only-secret-key',
  AWS_REGION: 'ap-southeast-2',
  AWS_S3_BUCKET: 'isra-test-bucket',
};

function withS3(t, fake = null) {
  Object.assign(process.env, AWS_TEST_ENV);
  setS3Client(fake);
  t.after(() => {
    setS3Client(null);
    for (const name of Object.keys(AWS_TEST_ENV)) delete process.env[name];
  });
}

const upload = (agent, { type = 'image/jpeg', filename = 'Hero Image.JPG', folder, body }) =>
  agent
    .post('/api/media/upload')
    .query({ filename, ...(folder ? { folder } : {}) })
    .set('Content-Type', type)
    .send(body ?? Buffer.from('fake image bytes'));

test('media: upload is 503 without S3, rejects big images, odd types and visitors', async () => {
  const res = await upload(ctx.asEditor, {}).expect(503);
  assert.equal(res.body.error, 'Media storage is not configured');

  const big = await upload(ctx.asEditor, { body: Buffer.alloc(6 * 1024 * 1024) }).expect(400);
  assert.match(big.body.error, /5 MB/);
  await upload(ctx.asEditor, { type: 'application/x-msdownload' }).expect(400);
  await upload(ctx.asEditor, { body: Buffer.alloc(0) }).expect(400);
  await upload(ctx.request, {}).expect(401);
});

/** A real JPEG of the given size, made on the spot. */
const jpeg = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: { r: 194, g: 32, b: 50 } } })
    .jpeg({ quality: 95 })
    .toBuffer();

test('media: a photo is stored in the private bucket as WebP, scaled down, through the API', async (t) => {
  const sent = [];
  withS3(t, { send: async (command) => sent.push(command.input) });

  const body = await jpeg(3000, 2000);
  const res = await upload(ctx.asEditor, { folder: 'Pages/Home', body }).expect(200);
  assert.match(res.body.key, /^pages\/home\/\d+-[0-9a-f]{8}-hero-image\.webp$/);
  // The permanent address is on this API, never the bucket's.
  assert.match(res.body.url, new RegExp(`/api/media/file/${res.body.key}$`));
  assert.equal(res.body.mimeType, 'image/webp');
  assert.equal(res.body.width, 2560);
  assert.equal(res.body.height, 1707);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].Bucket, 'isra-test-bucket');
  assert.equal(sent[0].Key, res.body.key);
  assert.equal(sent[0].ContentType, 'image/webp');
  assert.equal(sent[0].CacheControl, 'public, max-age=31536000, immutable');
  assert.equal(res.body.size, sent[0].Body.length);
  const stored = await sharp(sent[0].Body).metadata();
  assert.equal(stored.format, 'webp');
  assert.equal(stored.width, 2560);
});

test('media: drawings and other files are stored as they are; an unreadable photo is refused', async (t) => {
  const sent = [];
  withS3(t, { send: async (command) => sent.push(command.input) });

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  const res = await upload(ctx.asEditor, {
    type: 'image/svg+xml',
    filename: 'logo.svg',
    body: svg,
  }).expect(200);
  assert.match(res.body.key, /-logo\.svg$/);
  assert.equal(res.body.mimeType, 'image/svg+xml');
  assert.equal(sent[0].ContentType, 'image/svg+xml');
  assert.equal(sent[0].Body.toString(), svg.toString());

  const pdf = await upload(ctx.asEditor, {
    type: 'application/pdf',
    filename: 'report.pdf',
  }).expect(200);
  assert.match(pdf.body.key, /-report\.pdf$/);

  const bad = await upload(ctx.asEditor, { body: Buffer.from('not a photo') }).expect(400);
  assert.equal(bad.body.error, 'This image could not be read');
  assert.equal(sent.length, 2);
});

test('media: a file address redirects to a short lived presigned link, only for library files', async (t) => {
  withS3(t);
  const key = 'pages/home/1-abcdef12-hero.jpg';
  // Not in the library (the bucket may hold other projects' files): never served.
  await ctx.request.get(`/api/media/file/${key}`).expect(404);

  const created = await ctx.asEditor
    .post('/api/media')
    .send({ key, url: `http://api.test/api/media/file/${key}`, mimeType: 'image/jpeg', size: 10 })
    .expect(201);
  // Signing is local: no request reaches AWS.
  const res = await ctx.request.get(`/api/media/file/${key}`).expect(302);
  const link = new URL(res.headers.location);
  assert.equal(link.host, 'isra-test-bucket.s3.ap-southeast-2.amazonaws.com');
  assert.equal(link.pathname, `/${key}`);
  assert.ok(link.searchParams.get('X-Amz-Signature'));
  assert.equal(link.searchParams.get('X-Amz-Expires'), '3600');
  assert.equal(res.headers['cache-control'], 'public, max-age=3000');
  assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin');

  // Deleting it removes it from the bucket too (stubbed: no request reaches AWS).
  const sent = [];
  setS3Client({ send: async (command) => sent.push(command.input) });
  await ctx.asEditor.delete(`/api/media/${created.body.media.id}`).expect(200);
  assert.deepEqual(sent, [{ Bucket: 'isra-test-bucket', Key: key }]);
  await ctx.request.get(`/api/media/file/${key}`).expect(404);
});

test('media: record, list, update and delete', async () => {
  const created = await ctx.asEditor
    .post('/api/media')
    .send({
      key: 'uploads/1-abc-hero.jpg',
      url: 'https://cdn.test/uploads/1-abc-hero.jpg',
      alt: 'Students',
      width: 1600,
      height: 900,
      mimeType: 'image/jpeg',
      size: 2048,
    })
    .expect(201);
  const media = created.body.media;
  assert.equal(media.folder, 'uploads');
  assert.equal(media.uploadedBy, String(ctx.editor._id));

  await ctx.asEditor
    .post('/api/media')
    .send({
      key: 'docs/2-report.pdf',
      url: 'https://cdn.test/docs/2-report.pdf',
      mimeType: 'application/pdf',
      size: 9 * 1024 * 1024,
      folder: 'docs',
    })
    .expect(201);

  const list = await ctx.asEditor.get('/api/media').expect(200);
  assert.equal(list.body.total, 2);
  assert.deepEqual(list.body.folders, ['docs', 'uploads']);
  const inDocs = await ctx.asEditor.get('/api/media?folder=docs').expect(200);
  assert.equal(inDocs.body.items[0].key, 'docs/2-report.pdf');
  const found = await ctx.asEditor.get('/api/media?search=students').expect(200);
  assert.equal(found.body.items[0].id, media.id);

  const updated = await ctx.asEditor
    .put(`/api/media/${media.id}`)
    .send({ alt: 'ISRA students', folder: 'Home Page' })
    .expect(200);
  assert.equal(updated.body.media.alt, 'ISRA students');
  assert.equal(updated.body.media.folder, 'home-page');

  await ctx.asEditor.delete(`/api/media/${media.id}`).expect(200);
  await ctx.asEditor.get(`/api/media/${media.id}`).expect(404);
});

// ---------------------------------------------------------------------------------------------
// Revalidation for records
// ---------------------------------------------------------------------------------------------

test('saving records revalidates their tags', async (t) => {
  process.env.FRONTEND_URL = 'http://frontend.test';
  process.env.REVALIDATE_SECRET = 'shh';
  t.after(() => {
    delete process.env.FRONTEND_URL;
    delete process.env.REVALIDATE_SECRET;
  });
  const calls = stubFetch(t);
  const lastBody = () => JSON.parse(calls[calls.length - 1].options.body);

  await ctx.asEditor
    .post('/api/admin/events')
    .send({ title: 'Tagged Event', startAt: fromNow(1) })
    .expect(201);
  assert.deepEqual(lastBody(), { tags: ['events'], paths: ['/events/tagged-event'] });

  await ctx.asEditor.post('/api/admin/people').send({ name: 'Tagged Person' }).expect(201);
  assert.deepEqual(lastBody(), { tags: ['people'], paths: [] });

  await ctx.asAdmin.put('/api/admin/navigation/footer').send({ items: [] }).expect(200);
  assert.deepEqual(lastBody(), { tags: ['navigation'], paths: [] });

  await ctx.asAdmin.put('/api/admin/settings').send({ footerNote: 'x' }).expect(200);
  assert.deepEqual(lastBody(), { tags: ['settings'], paths: [] });

  await ctx.asAdmin.post('/api/admin/redirects').send({ from: '/t1', to: '/t2' }).expect(201);
  assert.deepEqual(lastBody(), { tags: ['redirects'], paths: [] });
  assert.equal(calls.length, 5);
});
