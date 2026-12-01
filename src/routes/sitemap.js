const { Router } = require('express');
const { buildSitemap } = require('../services/sitemap');

const router = Router();

router.get('/', async (req, res) => {
  res.json({ items: await buildSitemap() });
});

module.exports = router;
