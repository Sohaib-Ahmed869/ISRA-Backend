const { Router } = require('express');
const { dbState } = require('../config/db');

const router = Router();

router.get('/', (req, res) => {
  res.json({ status: 'ok', db: dbState(), uptime: Math.round(process.uptime()) });
});

module.exports = router;
