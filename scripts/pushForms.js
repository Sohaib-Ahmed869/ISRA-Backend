// Pushes form definitions from scripts/seed/forms.json through the admin API of a running
// backend (created, or updated by key), the companion of pushPages.js for forms found in the
// design. No backend restart needed.
//
//   node scripts/pushForms.js                       every form in scripts/seed/forms.json
//   node scripts/pushForms.js community-programs    only these keys
//
// Environment: the same as pushPages.js (API_URL, PUSH_EMAIL / PUSH_PASSWORD).
const fs = require('node:fs');
const path = require('node:path');

const API_URL = (process.env.API_URL || 'http://localhost:4100').replace(/\/+$/, '');
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API_URL);
const EMAIL = process.env.PUSH_EMAIL || (isLocal ? 'admin@isra.local' : '');
const PASSWORD = process.env.PUSH_PASSWORD || (isLocal ? 'isra-local-admin' : '');
const FORMS_FILE = path.join(__dirname, 'seed', 'forms.json');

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

async function pushForm(record) {
  const { fromDesign, ...fields } = record;
  void fromDesign;
  const { items } = await api(
    'GET',
    `/api/admin/forms?limit=100&search=${encodeURIComponent(record.key)}`,
  );
  const found = items.find((item) => item.key === record.key);
  if (found) await api('PUT', `/api/admin/forms/${found.id}`, fields);
  else await api('POST', '/api/admin/forms', fields);
  return `${found ? 'updated' : 'created'} ${record.key}`;
}

async function main() {
  if (!EMAIL || !PASSWORD) throw new Error('Set PUSH_EMAIL and PUSH_PASSWORD for a non local API');
  const wanted = process.argv.slice(2);
  const records = JSON.parse(fs.readFileSync(FORMS_FILE, 'utf8')).filter(
    (record) => wanted.length === 0 || wanted.includes(record.key),
  );
  token = (await api('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD })).token;
  for (const record of records) console.log(await pushForm(record));
  console.log(`Done: ${records.length} form(s) pushed to ${API_URL}`);
}

main().catch((error) => {
  console.error('push:forms failed:', error.message);
  process.exit(1);
});
