const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, stubFetch } = require('./helpers');
const { setTransport } = require('../src/config/email');
const FormSubmission = require('../src/models/FormSubmission');

let ctx;
before(async () => {
  ctx = await setup();
});
after(teardown);

const contactForm = {
  key: 'contact',
  name: 'Contact',
  recipients: ['office@test.local'],
  successMessage: 'Thanks, we will be in touch.',
  fields: [
    { name: 'name', label: 'Full name', type: 'text', required: true, width: 'half' },
    { name: 'email', label: 'Email', type: 'email', required: true, width: 'half' },
    { name: 'campus', label: 'Campus', type: 'select', options: ['Sydney', 'Melbourne'] },
    { name: 'message', label: 'Message', type: 'textarea' },
    { name: 'consent', label: 'Consent', type: 'checkbox', required: true },
  ],
};

const valid = {
  name: 'Aisha Khan',
  email: 'aisha@test.local',
  campus: 'Sydney',
  message: 'Hello, "ISRA"',
  consent: true,
};

const submit = (key, data, extra = {}) =>
  ctx.request.post(`/api/forms/${key}/submit`).send({ data, pagePath: '/contact', ...extra });

let form;

test('forms: admin create, read, update and validation', async () => {
  const created = await ctx.asEditor.post('/api/admin/forms').send(contactForm).expect(201);
  form = created.body.form;
  assert.equal(form.key, 'contact');
  assert.deepEqual(form.fields[2], {
    name: 'campus',
    label: 'Campus',
    type: 'select',
    required: false,
    options: ['Sydney', 'Melbourne'],
    placeholder: '',
    width: 'full',
  });

  // The key is generated from the name when it is not given, and stays unique.
  const auto = await ctx.asEditor
    .post('/api/admin/forms')
    .send({ name: 'Book a Community Talk' })
    .expect(201);
  assert.equal(auto.body.form.key, 'book-a-community-talk');
  const twin = await ctx.asEditor.post('/api/admin/forms').send({ name: 'Contact' }).expect(201);
  assert.equal(twin.body.form.key, 'contact-2');
  await ctx.asEditor.delete(`/api/admin/forms/${twin.body.form.id}`).expect(200);

  await ctx.asEditor
    .post('/api/admin/forms')
    .send({ name: 'Bad', fields: [{ name: 'a', type: 'file' }] })
    .expect(400);
  await ctx.asEditor
    .post('/api/admin/forms')
    .send({ name: 'Bad', fields: [{ name: 'a' }, { name: 'a' }] })
    .expect(400);
  await ctx.asEditor
    .post('/api/admin/forms')
    .send({ name: 'Bad', recipients: ['not-an-email'] })
    .expect(400);

  const updated = await ctx.asEditor
    .put(`/api/admin/forms/${form.id}`)
    .send({ name: 'Contact us' })
    .expect(200);
  assert.equal(updated.body.form.name, 'Contact us');
  assert.equal(updated.body.form.key, 'contact');
  assert.equal(updated.body.form.fields.length, 5);

  const list = await ctx.asEditor.get('/api/admin/forms').expect(200);
  assert.equal(list.body.total, 2);
});

test('forms: the public definition has no recipients', async () => {
  const res = await ctx.request.get('/api/forms/contact').expect(200);
  assert.deepEqual(Object.keys(res.body.form).sort(), ['fields', 'key', 'name', 'successMessage']);
  assert.equal(res.body.form.fields.length, 5);
  assert.equal(res.body.form.successMessage, 'Thanks, we will be in touch.');
  await ctx.request.get('/api/forms/missing').expect(404);
});

test('forms: submit saves the submission; without SMTP the email is skipped', async (t) => {
  t.mock.method(console, 'log', () => {});
  const res = await submit('contact', { ...valid, extra: 'dropped' }).expect(200);
  assert.deepEqual(res.body, { ok: true, message: 'Thanks, we will be in touch.' });

  const stored = await FormSubmission.findOne().lean();
  assert.deepEqual(stored.data, valid);
  assert.equal(stored.pagePath, '/contact');
  assert.equal(stored.emailStatus, 'skipped');
  assert.equal(stored.read, false);
  assert.ok(stored.ip);
});

test('forms: submissions are validated against the form fields', async () => {
  const cases = [
    [{ ...valid, name: '  ' }, /Full name is required/],
    [{ ...valid, email: 'nope' }, /valid email/],
    [{ ...valid, campus: 'Perth' }, /invalid option/],
    [{ ...valid, consent: false }, /Consent is required/],
  ];
  for (const [data, pattern] of cases) {
    const res = await submit('contact', data).expect(400);
    assert.match(res.body.error, pattern);
  }
  await ctx.request.post('/api/forms/contact/submit').send({ pagePath: '/x' }).expect(400);
  await submit('missing', valid).expect(404);
  assert.equal(await FormSubmission.countDocuments(), 1);
});

test('forms: with SMTP set the notification is sent and recorded', async (t) => {
  process.env.SMTP_USER = 'sender@test.local';
  process.env.SMTP_PASS = 'app-password';
  const sent = [];
  setTransport({ sendMail: async (message) => sent.push(message) });
  t.after(() => {
    setTransport(null);
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
  });

  await submit('contact', { ...valid, name: 'Bilal Ahmed', email: 'bilal@test.local' }).expect(200);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ['office@test.local']);
  assert.equal(sent[0].from.address, 'sender@test.local');
  assert.equal(sent[0].from.name, 'ISRA Academy');
  assert.equal(sent[0].replyTo, 'bilal@test.local');
  assert.match(sent[0].subject, /Contact us/);
  assert.match(sent[0].html, /Bilal Ahmed/);
  assert.match(sent[0].html, /ISRA Academy/);

  const stored = await FormSubmission.findOne({ 'data.name': 'Bilal Ahmed' }).lean();
  assert.equal(stored.emailStatus, 'sent');
});

test('forms: a failed email never fails the request', async (t) => {
  process.env.SMTP_USER = 'sender@test.local';
  process.env.SMTP_PASS = 'app-password';
  setTransport({
    sendMail: async () => {
      throw new Error('SMTP is down');
    },
  });
  t.mock.method(console, 'error', () => {});
  t.after(() => {
    setTransport(null);
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
  });

  await submit('contact', { ...valid, name: 'Carla Diaz', email: 'carla@test.local' }).expect(200);
  const stored = await FormSubmission.findOne({ 'data.name': 'Carla Diaz' }).lean();
  assert.equal(stored.emailStatus, 'failed');
});

test('forms: reCAPTCHA is checked when the secret is set', async (t) => {
  process.env.RECAPTCHA_SECRET_KEY = 'recaptcha-secret';
  t.after(() => delete process.env.RECAPTCHA_SECRET_KEY);
  t.mock.method(console, 'log', () => {});
  const calls = stubFetch(t, (url, options) => ({
    ok: true,
    json: async () => ({ success: options.body.get('response') === 'good-token' }),
  }));
  const before = await FormSubmission.countDocuments();

  const missing = await submit('contact', valid).expect(400);
  assert.match(missing.body.error, /reCAPTCHA/);
  await submit('contact', valid, { recaptchaToken: 'bad-token' }).expect(400);
  assert.equal(await FormSubmission.countDocuments(), before);

  await submit(
    'contact',
    { ...valid, name: 'Dina Verified' },
    { recaptchaToken: 'good-token' },
  ).expect(200);
  assert.equal(await FormSubmission.countDocuments(), before + 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://www.google.com/recaptcha/api/siteverify');
  assert.equal(calls[1].options.body.get('secret'), 'recaptcha-secret');
});

test('submissions: list, filter, search and mark as read', async () => {
  const list = await ctx.asEditor.get('/api/admin/submissions').expect(200);
  assert.equal(list.body.total, 4);
  assert.equal(list.body.unread, 4);
  assert.equal(list.body.page, 1);
  const first = list.body.items[0];
  assert.deepEqual(first.form, { id: form.id, key: 'contact', name: 'Contact us' });
  assert.equal(first.data.name, 'Dina Verified');
  assert.equal(first.searchText, undefined);

  const byKey = await ctx.asEditor.get('/api/admin/submissions?form=contact').expect(200);
  assert.equal(byKey.body.total, 4);
  const byId = await ctx.asEditor.get(`/api/admin/submissions?form=${form.id}`).expect(200);
  assert.equal(byId.body.total, 4);
  const other = await ctx.asEditor
    .get('/api/admin/submissions?form=book-a-community-talk')
    .expect(200);
  assert.equal(other.body.total, 0);
  const search = await ctx.asEditor.get('/api/admin/submissions?search=bilal').expect(200);
  assert.equal(search.body.total, 1);
  const paged = await ctx.asEditor.get('/api/admin/submissions?limit=3&page=2').expect(200);
  assert.equal(paged.body.items.length, 1);
  assert.equal(paged.body.pages, 2);

  const read = await ctx.asEditor
    .patch(`/api/admin/submissions/${first.id}`)
    .send({ read: true })
    .expect(200);
  assert.equal(read.body.submission.read, true);
  const unread = await ctx.asEditor.get('/api/admin/submissions?read=false').expect(200);
  assert.equal(unread.body.total, 3);
  await ctx.asEditor.patch(`/api/admin/submissions/${first.id}`).send({ read: 'yes' }).expect(400);
  await ctx.request.get('/api/admin/submissions').expect(401);
});

test('submissions: CSV export', async () => {
  const res = await ctx.asEditor.get('/api/admin/submissions/export?form=contact').expect(200);
  assert.match(res.headers['content-type'], /^text\/csv/);
  assert.match(res.headers['content-disposition'], /attachment; filename="submissions-/);

  const lines = res.text.trim().split('\r\n');
  assert.equal(lines[0], 'Submitted,Form,Page,name,email,campus,message,consent,Email status,Read');
  assert.equal(lines.length, 5);
  const aisha = lines.find((line) => line.includes('Aisha Khan'));
  // Quotes inside a value are doubled and the value is wrapped in quotes.
  assert.ok(
    aisha.includes(
      ',Contact us,/contact,Aisha Khan,aisha@test.local,Sydney,"Hello, ""ISRA""",true,skipped,no',
    ),
  );
  assert.ok(lines.find((line) => line.includes('Dina Verified')).endsWith(',yes'));
});

test('deleting a form removes its submissions', async () => {
  await ctx.asEditor.delete(`/api/admin/forms/${form.id}`).expect(200);
  assert.equal(await FormSubmission.countDocuments(), 0);
  await ctx.request.get('/api/forms/contact').expect(404);
});
