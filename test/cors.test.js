const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

// The CORS origin is read when the app loads, so this file loads its own copy of the app.
test('CORS: a FRONTEND_URL saved with a trailing slash still allows the site', async () => {
  process.env.FRONTEND_URL = 'https://isra.example/';
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${require('node:path').sep}src${require('node:path').sep}`)) {
      delete require.cache[key];
    }
  }
  const app = require('../src/app');
  try {
    const res = await request(app)
      .options('/api/donations/checkout')
      .set('Origin', 'https://isra.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    assert.equal(res.headers['access-control-allow-origin'], 'https://isra.example');
  } finally {
    delete process.env.FRONTEND_URL;
  }
});
