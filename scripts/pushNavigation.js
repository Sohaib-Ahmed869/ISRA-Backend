// Pushes the menus in scripts/seed/navigation.json through the admin API of a running backend,
// the same way pushPages.js does for pages. Handy locally: no backend restart needed.
//
//   node scripts/pushNavigation.js            every menu (header, footer, bottomBar)
//   node scripts/pushNavigation.js header     only these menus
//
// Environment (read at run time only, never stored): API_URL, PUSH_EMAIL, PUSH_PASSWORD.
// The login defaults to the dev:memory admin only when API_URL is a localhost address.
const fs = require('node:fs');
const path = require('node:path');

const API_URL = (process.env.API_URL || 'http://localhost:4100').replace(/\/+$/, '');
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API_URL);
const EMAIL = process.env.PUSH_EMAIL || (isLocal ? 'admin@isra.local' : '');
const PASSWORD = process.env.PUSH_PASSWORD || (isLocal ? 'isra-local-admin' : '');

async function api(method, route, body, token) {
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

async function main() {
  if (!EMAIL || !PASSWORD) throw new Error('Set PUSH_EMAIL and PUSH_PASSWORD for a non local API');
  const menus = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'seed', 'navigation.json'), 'utf8'),
  );
  const wanted = process.argv.slice(2);
  const { token } = await api('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD });
  for (const key of Object.keys(menus)) {
    if (wanted.length && !wanted.includes(key)) continue;
    await api('PUT', `/api/admin/navigation/${key}`, { items: menus[key] }, token);
    console.log(`saved ${key} (${menus[key].length} items)`);
  }
}

main().catch((error) => {
  console.error('push navigation failed:', error.message);
  process.exit(1);
});
