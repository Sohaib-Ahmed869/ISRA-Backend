// Pushes page seed files through the admin API of a running backend, so pages are created,
// updated and published exactly as an editor would do it (revisions and revalidation included).
// Handy while building pages locally: no backend restart needed.
//
//   node scripts/pushPages.js                       every file in scripts/seed/pages
//   node scripts/pushPages.js about-overview home   only these files (names without .json)
//   node scripts/pushPages.js --live                 to the live backend: asks for its address,
//                                                    the admin email and the password (hidden)
//
// Environment (read at run time only, never stored):
//   API_URL            default http://localhost:4100 (the local dev:memory stack)
//   PUSH_EMAIL / PUSH_PASSWORD   admin login. They default to the dev:memory admin only when
//                      API_URL is a localhost address; for any other host they are required.
const fs = require('node:fs');
const path = require('node:path');
const { withBlockIds } = require('./seedContent');

const readline = require('node:readline');

const LIVE = process.argv.includes('--live');
let API_URL = (process.env.API_URL || 'http://localhost:4100').replace(/\/+$/, '');
const isLocalUrl = (url) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
let EMAIL = process.env.PUSH_EMAIL || (isLocalUrl(API_URL) && !LIVE ? 'admin@isra.local' : '');
let PASSWORD =
  process.env.PUSH_PASSWORD || (isLocalUrl(API_URL) && !LIVE ? 'isra-local-admin' : '');

/** Asks a question in the terminal; a hidden answer is not shown while it is typed. */
// Answers are queued as lines arrive, so none is lost when they come faster than the questions.
let reader = null;
let hiding = false;
const answers = [];
const waiting = [];
function ask(question, hidden = false) {
  if (!reader) {
    reader = readline.createInterface({ input: process.stdin, output: process.stdout });
    const write = reader._writeToOutput.bind(reader);
    // While a hidden answer is typed, the terminal is not shown the letters.
    reader._writeToOutput = (text) => write(hiding ? '' : text);
    reader.on('line', (line) => {
      if (waiting.length) waiting.shift()(line.trim());
      else answers.push(line.trim());
    });
  }
  process.stdout.write(question);
  hiding = hidden;
  return new Promise((resolve) => {
    const done = (answer) => {
      hiding = false;
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    };
    if (answers.length) done(answers.shift());
    else waiting.push(done);
  });
}
const PAGES_DIR = path.join(__dirname, 'seed', 'pages');

let token = '';

async function api(method, route, body) {
  const response = await fetch(`${API_URL}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${method} ${route} failed (${response.status}): ${payload.error || ''}`);
  }
  return payload;
}

async function findByPath(fullPath) {
  const slug = fullPath.split('/').filter(Boolean).pop() || 'home';
  const { items } = await api('GET', `/api/pages?limit=100&search=${encodeURIComponent(slug)}`);
  return items.find((item) => item.fullPath === fullPath) || null;
}

async function pushPage(record) {
  const fullPath =
    record.path === '/' ? '/' : `/${record.path.split('/').filter(Boolean).join('/')}`;
  const segments = fullPath.split('/').filter(Boolean);
  const slug = segments.length ? segments[segments.length - 1] : 'home';
  const parentPath = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : null;

  const fields = {
    title: record.title,
    area: record.area,
    headerStyle: record.headerStyle,
    seo: record.seo,
    draftData: record.data ? withBlockIds(record.data, fullPath) : undefined,
  };

  let page = await findByPath(fullPath);
  if (page) {
    await api('PUT', `/api/pages/${page.id}`, fields);
  } else {
    let parent = null;
    if (parentPath) {
      const found = await findByPath(parentPath);
      if (!found) throw new Error(`Parent ${parentPath} of ${fullPath} does not exist yet`);
      parent = found.id;
    }
    page = (await api('POST', '/api/pages', { ...fields, slug, parent })).page;
  }
  if (record.publish) await api('POST', `/api/pages/${page.id}/publish`, { label: 'Seeded' });
  return `${record.publish ? 'published' : 'saved'} ${fullPath}`;
}

async function main() {
  if (LIVE) {
    if (isLocalUrl(API_URL))
      API_URL = (
        await ask('Live backend address (from Render, e.g. https://isra-backend.onrender.com): ')
      ).replace(/\/+$/, '');
    if (!EMAIL) EMAIL = await ask('Live admin email: ');
    if (!PASSWORD) PASSWORD = await ask('Live admin password (hidden): ', true);
    reader?.close();
  }
  if (!EMAIL || !PASSWORD) throw new Error('Set PUSH_EMAIL and PUSH_PASSWORD for a non local API');
  const wanted = process.argv
    .slice(2)
    .filter((arg) => arg !== '--live')
    .map((name) => name.replace(/\.json$/, ''));
  const files = fs
    .readdirSync(PAGES_DIR)
    .filter((file) => file.endsWith('.json'))
    .filter((file) => wanted.length === 0 || wanted.includes(file.replace(/\.json$/, '')));
  const records = files
    .map((file) => JSON.parse(fs.readFileSync(path.join(PAGES_DIR, file), 'utf8')))
    // Parents first.
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);

  token = (await api('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD })).token;
  for (const record of records) console.log(await pushPage(record));
  console.log(`Done: ${records.length} page(s) pushed to ${API_URL}`);
}

main().catch((error) => {
  console.error('push:pages failed:', error.message);
  // Exit once the terminal reader has closed; exiting at once crashes Node on Windows.
  reader?.close();
  process.exitCode = 1;
});
