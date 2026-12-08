const { Router } = require('express');
const Donation = require('../models/Donation');
const { requireEditor, requireAdmin } = require('../middleware/auth');
const { validateIdParam } = require('../middleware/validate');
const { monthlyGifts } = require('../services/giving');
const { cancelGift } = require('../services/monthlyActions');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { isTestMode } = require('../config/stripe');
const { ADMIN_PAGE_SIZE, SUBSCRIPTION_STATUSES } = require('../config/constants');

// /api/admin/monthly: every monthly gift that was paid at least once. Editors and admins view;
// only admins cancel.
const router = Router();
router.use(requireEditor);
router.param('id', validateIdParam);

function row({ gift, totalPaid, payments, lastPaidAt }) {
  return { ...serialize(gift), totalPaid, paymentsCount: payments, lastPaidAt };
}

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const search = searchFilter(req.query.search, ['donor.name', 'donor.email']) || {};
  const filter = { ...search };
  if (SUBSCRIPTION_STATUSES.includes(req.query.status))
    filter.subscriptionStatus = req.query.status;

  const [{ items, total }, counts] = await Promise.all([
    monthlyGifts(filter, { skip: paging.skip, limit: paging.limit }),
    Donation.aggregate([
      { $match: { ...search, frequency: 'monthly', paidAt: { $ne: null } } },
      { $group: { _id: '$subscriptionStatus', n: { $sum: 1 } } },
    ]),
  ]);
  const byStatus = Object.fromEntries(counts.map((entry) => [entry._id, entry.n]));
  res.json({
    ...paged(items.map(row), total, paging),
    counts: {
      all: counts.reduce((sum, entry) => sum + entry.n, 0),
      ...Object.fromEntries(SUBSCRIPTION_STATUSES.map((status) => [status, byStatus[status] || 0])),
    },
    testMode: isTestMode(),
  });
});

// Cancel on a donor's request. Records which staff member did it.
router.post('/:id/cancel', requireAdmin, async (req, res) => {
  const gift = await Donation.findById(req.params.id);
  if (!gift) throw createError(404, 'Monthly gift not found');
  const cancelled = await cancelGift(gift, {
    by: 'staff',
    userId: req.user._id,
    name: req.user.name,
  });
  const { items } = await monthlyGifts({ _id: cancelled._id });
  res.json({ gift: row(items[0]) });
});

module.exports = router;
