const { Router } = require('express');
const mongoose = require('mongoose');
const { HEALTH_DB_PING_TIMEOUT_MS } = require('../config/constants');

// Uptime monitor endpoints. Public, outside every rate limit and login, and they never reveal
// versions, counts, hosts or error messages. Exact paths, so /health/anything-else is a 404.
const router = Router();

// Liveness: the process is up and answering. Never touches the database.
router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ ok: true });
});

// 'ok', 'fail' or 'timeout'. The timer is cleared so a fast ping leaves nothing behind.
async function pingDb() {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), HEALTH_DB_PING_TIMEOUT_MS);
  });
  const ping = mongoose.connection.db
    .admin()
    .ping()
    .then(
      () => 'ok',
      () => 'fail',
    );
  try {
    return await Promise.race([ping, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Readiness: the database is connected and answers a ping within the timeout.
router.get('/ready', async (req, res) => {
  let mongo = 'down';
  if (mongoose.connection.readyState === 1) {
    try {
      mongo = await pingDb();
    } catch {
      mongo = 'fail';
    }
  }
  res
    .status(mongo === 'ok' ? 200 : 503)
    .set('Cache-Control', 'no-store')
    .json(mongo === 'ok' ? { status: 'ok', mongo } : { status: 'degraded', mongo });
});

module.exports = router;
