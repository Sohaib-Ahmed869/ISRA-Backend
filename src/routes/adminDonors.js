const { Router } = require('express');
const Donor = require('../models/Donor');
const { requirePermission } = require('../middleware/auth');
const { z } = require('../middleware/validate');
const {
  donorRows,
  sumPayments,
  paymentRows,
  monthlyGifts,
  financialYears,
} = require('../services/giving');
const { statementPdf, statementFilename, sendPdf } = require('../services/receiptPdf');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged } = require('../utils/paginate');
const { sendCsv } = require('../utils/csv');
const { parseFy } = require('../utils/financialYear');
const { createError } = require('../utils/httpError');
const { ADMIN_PAGE_SIZE } = require('../config/constants');

// /api/admin/donors (editor+): one row per donor email, so guests appear next to accounts.
// Staff never see a donor's password or codes.
const router = Router();
router.use(requirePermission('donors'));

const emailParam = z.email().trim().toLowerCase();

function readEmail(req) {
  const parsed = emailParam.safeParse(req.params.email);
  if (!parsed.success) throw createError(404, 'Donor not found');
  return parsed.data;
}

const listQuery = (query) => ({
  search: query.search,
  sort: query.sort === 'lastGift' ? 'lastGift' : 'total',
});

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const { items, total } = await donorRows({
    ...listQuery(req.query),
    skip: paging.skip,
    limit: paging.limit,
  });
  res.json(paged(serialize(items), total, paging));
});

router.get('/export', async (req, res) => {
  const { items } = await donorRows(listQuery(req.query));
  const money = (cents) => (cents / 100).toFixed(2);
  sendCsv(
    res,
    `donors-${new Date().toISOString().slice(0, 10)}.csv`,
    [
      'Name',
      'Email',
      'Account',
      'Total given',
      'Payments',
      'Active monthly',
      'First gift',
      'Last gift',
    ],
    items.map((row) => [
      row.name,
      row.email,
      row.account,
      money(row.totalGiven),
      row.payments,
      row.activeMonthly,
      row.firstGiftAt,
      row.lastGiftAt,
    ]),
  );
});

// What staff see about an account: contact details only.
function staffView(donor) {
  if (!donor) return null;
  const plain = serialize(donor);
  return {
    id: plain.id,
    firstName: plain.firstName,
    lastName: plain.lastName,
    email: plain.email,
    phone: plain.phone,
    address: plain.address,
    emailVerified: Boolean(plain.emailVerifiedAt),
    emailVerifiedAt: plain.emailVerifiedAt,
    lastLoginAt: plain.lastLoginAt,
    createdAt: plain.createdAt,
  };
}

router.get('/:email', async (req, res) => {
  const email = readEmail(req);
  const match = { 'donor.email': email };
  const [account, totals, payments, monthly, years] = await Promise.all([
    Donor.findOne({ email }),
    sumPayments(match),
    paymentRows(match, undefined, { includeRefunded: true }),
    monthlyGifts(match),
    financialYears(match),
  ]);
  if (!account && !payments.length && !monthly.items.length) {
    throw createError(404, 'Donor not found');
  }
  const name = account
    ? `${account.firstName} ${account.lastName}`.trim()
    : payments[0]
      ? payments[0].donor.name
      : '';
  res.json({
    donor: {
      email,
      name,
      account: staffView(account),
      totals: {
        totalGiven: totals.total,
        payments: totals.count,
        firstGiftAt: totals.firstAt,
        lastGiftAt: totals.lastAt,
      },
      payments: serialize(payments),
      monthly: monthly.items.map(({ gift, totalPaid, payments: count, lastPaidAt }) => ({
        ...serialize(gift),
        totalPaid,
        paymentsCount: count,
        lastPaidAt,
      })),
      financialYears: years,
    },
  });
});

router.get('/:email/statements/:fy', async (req, res) => {
  const email = readEmail(req);
  const { fy, start, end } = parseFy(req.params.fy);
  const match = { 'donor.email': email };
  const [account, payments, any] = await Promise.all([
    Donor.findOne({ email }),
    paymentRows(match, { from: start, to: end }, { sort: { paidAt: 1 } }),
    paymentRows(match, undefined, { limit: 1 }),
  ]);
  if (!account && !any.length) throw createError(404, 'Donor not found');
  const name = account ? `${account.firstName} ${account.lastName}`.trim() : any[0].donor.name;
  sendPdf(res, statementFilename(fy), await statementPdf({ name, email, fy, payments }));
});

module.exports = router;
