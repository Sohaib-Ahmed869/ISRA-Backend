const Donation = require('../models/Donation');
const Donor = require('../models/Donor');
const { fyOf, fyExpression, parseFy, zonedMidnight } = require('../utils/financialYear');
const { escapeRegex } = require('../utils/paginate');
const { TIME_ZONE, DONOR_RECENT_GIFTS } = require('../config/constants');

// The one definition of "money given". Every total, count, list, statement and dashboard figure
// is built from these payment rows, so nothing can drift from the real gifts:
//   - the first payment of a gift counts while the gift's status is `paid` (a refunded first
//     payment has status `refunded` and drops out);
//   - every monthly renewal counts unless it was refunded (`refundedAt`);
//   - a gift that was started but never paid has no paidAt and no rows.
// Amounts are integer cents.

// A monthly gift that is running and paid for.
const ACTIVE_MONTHLY = {
  frequency: 'monthly',
  paidAt: { $ne: null },
  subscriptionStatus: 'active',
};

const PAYMENT_FIELDS = {
  donationId: '$_id',
  donor: 1,
  donorAccount: 1,
  items: 1,
  frequency: 1,
  currency: 1,
  status: 1,
  subscriptionStatus: 1,
  livemode: 1,
};

// includeRefunded adds refunded payments (status "refunded") for history tables. Totals,
// statements and dashboards never pass it.
function paymentStages({ includeRefunded = false } = {}) {
  const renewalRefunded = { $ne: [{ $ifNull: ['$$r.refundedAt', null] }, null] };
  const firstCounts = includeRefunded
    ? { $in: ['$status', ['paid', 'refunded']] }
    : { $eq: ['$status', 'paid'] };
  return [
    {
      $project: {
        ...PAYMENT_FIELDS,
        payments: {
          $concatArrays: [
            {
              $cond: [
                firstCounts,
                [
                  {
                    invoice: null,
                    renewal: false,
                    amount: '$total',
                    paidAt: '$paidAt',
                    receiptNumber: '$receiptNumber',
                    emailStatus: '$emailStatus',
                    reference: '$stripePaymentIntentId',
                    paymentStatus: '$status',
                  },
                ],
                [],
              ],
            },
            {
              $map: {
                input: {
                  $filter: {
                    input: { $ifNull: ['$renewals', []] },
                    as: 'r',
                    cond: includeRefunded ? true : { $not: [renewalRefunded] },
                  },
                },
                as: 'r',
                in: {
                  invoice: '$$r.stripeInvoiceId',
                  renewal: true,
                  amount: '$$r.amount',
                  paidAt: '$$r.paidAt',
                  receiptNumber: '$$r.receiptNumber',
                  emailStatus: '$$r.emailStatus',
                  reference: {
                    $cond: [
                      { $gt: [{ $strLenCP: { $ifNull: ['$$r.stripePaymentIntentId', ''] } }, 0] },
                      '$$r.stripePaymentIntentId',
                      '$$r.stripeInvoiceId',
                    ],
                  },
                  paymentStatus: { $cond: [renewalRefunded, 'refunded', 'paid'] },
                },
              },
            },
          ],
        },
      },
    },
    { $unwind: '$payments' },
    {
      $replaceWith: {
        $mergeObjects: [{ $unsetField: { field: 'payments', input: '$$ROOT' } }, '$payments'],
      },
    },
    { $project: { _id: 0 } },
  ];
}

// Aggregation stages that turn the donations matching `match` into one row per paid payment,
// optionally limited to payments made in [from, to).
function paymentPipeline(match = {}, { from, to } = {}, { includeRefunded = false } = {}) {
  const donationMatch = { ...match, paidAt: { $ne: null, ...(to ? { $lt: to } : {}) } };
  const stages = [{ $match: donationMatch }, ...paymentStages({ includeRefunded })];
  if (from || to) {
    stages.push({
      $match: { paidAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } },
    });
  }
  return stages;
}

async function paymentRows(
  match,
  range,
  { sort = { paidAt: -1 }, skip = 0, limit = 0, includeRefunded = false } = {},
) {
  const stages = [...paymentPipeline(match, range, { includeRefunded }), { $sort: sort }];
  if (skip) stages.push({ $skip: skip });
  if (limit) stages.push({ $limit: limit });
  return Donation.aggregate(stages);
}

// One page of payment rows plus the total count: { items, total }.
async function pagedPaymentRows(match, range, { skip, limit, extraMatch, includeRefunded } = {}) {
  const stages = [...paymentPipeline(match, range, { includeRefunded })];
  if (extraMatch) stages.push({ $match: extraMatch });
  const [result] = await Donation.aggregate([
    ...stages,
    { $sort: { paidAt: -1 } },
    { $facet: { items: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } },
  ]);
  return { items: result.items, total: result.total[0] ? result.total[0].n : 0 };
}

// { total, count, firstAt, lastAt, donors } for the payments of `match` in `range`.
async function sumPayments(match, range) {
  const [row] = await Donation.aggregate([
    ...paymentPipeline(match, range),
    {
      $group: {
        _id: null,
        total: { $sum: '$amount' },
        count: { $sum: 1 },
        firstAt: { $min: '$paidAt' },
        lastAt: { $max: '$paidAt' },
        emails: { $addToSet: '$donor.email' },
      },
    },
  ]);
  return {
    total: row ? row.total : 0,
    count: row ? row.count : 0,
    firstAt: row ? row.firstAt : null,
    lastAt: row ? row.lastAt : null,
    donors: row ? row.emails.length : 0,
  };
}

// Financial years that have payments, newest first: [{ fy: '2025-26', total, count }].
async function financialYears(match) {
  const rows = await Donation.aggregate([
    ...paymentPipeline(match),
    { $group: { _id: fyExpression('$paidAt'), total: { $sum: '$amount' }, count: { $sum: 1 } } },
    { $sort: { _id: -1 } },
  ]);
  return rows.map((row) => ({ fy: row._id, total: row.total, count: row.count }));
}

// Totals per donation id: Map(id -> { total, count, lastAt }).
async function totalsByDonation(ids) {
  if (!ids.length) return new Map();
  const rows = await Donation.aggregate([
    ...paymentPipeline({ _id: { $in: ids } }),
    {
      $group: {
        _id: '$donationId',
        total: { $sum: '$amount' },
        count: { $sum: 1 },
        lastAt: { $max: '$paidAt' },
      },
    },
  ]);
  return new Map(rows.map((row) => [String(row._id), row]));
}

// Monthly gifts that were actually paid at least once (a started but unpaid gift never shows),
// with the totals of their payments.
async function monthlyGifts(match, { sort = { paidAt: -1 }, skip = 0, limit = 0 } = {}) {
  const filter = { ...match, frequency: 'monthly', paidAt: { $ne: null } };
  let query = Donation.find(filter).sort(sort).skip(skip);
  if (limit) query = query.limit(limit);
  const [gifts, count] = await Promise.all([query, Donation.countDocuments(filter)]);
  const totals = await totalsByDonation(gifts.map((gift) => gift._id));
  const items = gifts.map((gift) => {
    const sums = totals.get(String(gift._id)) || { total: 0, count: 0, lastAt: null };
    return { gift, totalPaid: sums.total, payments: sums.count, lastPaidAt: sums.lastAt };
  });
  return { items, total: count };
}

// The current Sydney financial year as a range.
const currentFyRange = () => parseFy(fyOf());

// What the donor dashboard shows.
async function donorSummary(donorId) {
  const match = { donorAccount: donorId };
  const fy = currentFyRange();
  const [all, thisYear, active, recent, years] = await Promise.all([
    sumPayments(match),
    sumPayments(match, { from: fy.start, to: fy.end }),
    Donation.countDocuments({ ...match, ...ACTIVE_MONTHLY }),
    paymentRows(match, undefined, { limit: DONOR_RECENT_GIFTS, includeRefunded: true }),
    financialYears(match),
  ]);
  return {
    totalGiven: all.total,
    paymentCount: all.count,
    givenThisFinancialYear: thisYear.total,
    financialYear: fy.fy,
    activeMonthlyGifts: active,
    lastGiftAt: all.lastAt,
    recent,
    financialYears: years,
  };
}

// ---------------------------------------------------------------------------------------------
// CMS: donors (one row per email, guests included) and the dashboard
// ---------------------------------------------------------------------------------------------

function donorSearch(search) {
  const term = typeof search === 'string' ? search.trim() : '';
  if (!term) return null;
  const regex = new RegExp(escapeRegex(term), 'i');
  return { $or: [{ name: regex }, { email: regex }] };
}

// One row per donor email: everyone who has paid, plus every account (even with no gifts yet).
function donorRowsPipeline({ search, sort }) {
  const stages = [
    ...paymentPipeline({}),
    { $sort: { paidAt: 1 } },
    {
      $group: {
        _id: '$donor.email',
        name: { $last: '$donor.name' },
        totalGiven: { $sum: '$amount' },
        payments: { $sum: 1 },
        firstGiftAt: { $min: '$paidAt' },
        lastGiftAt: { $max: '$paidAt' },
      },
    },
    {
      $unionWith: {
        coll: Donor.collection.collectionName,
        pipeline: [
          {
            $project: {
              _id: '$email',
              name: { $trim: { input: { $concat: ['$firstName', ' ', '$lastName'] } } },
              totalGiven: { $literal: 0 },
              payments: { $literal: 0 },
              firstGiftAt: null,
              lastGiftAt: null,
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: '$_id',
        names: { $push: '$name' },
        totalGiven: { $sum: '$totalGiven' },
        payments: { $sum: '$payments' },
        firstGiftAt: { $min: '$firstGiftAt' },
        lastGiftAt: { $max: '$lastGiftAt' },
      },
    },
    {
      $lookup: {
        from: Donor.collection.collectionName,
        localField: '_id',
        foreignField: 'email',
        as: 'account',
        pipeline: [{ $project: { firstName: 1, lastName: 1, emailVerifiedAt: 1 } }],
      },
    },
    {
      $lookup: {
        from: Donation.collection.collectionName,
        localField: '_id',
        foreignField: 'donor.email',
        as: 'activeMonthly',
        pipeline: [{ $match: ACTIVE_MONTHLY }, { $project: { _id: 1 } }],
      },
    },
    {
      $project: {
        _id: 0,
        email: '$_id',
        // The account name wins; otherwise the name on the latest gift.
        name: {
          $cond: [
            { $gt: [{ $size: '$account' }, 0] },
            {
              $trim: {
                input: {
                  $concat: [{ $first: '$account.firstName' }, ' ', { $first: '$account.lastName' }],
                },
              },
            },
            { $first: '$names' },
          ],
        },
        account: {
          $cond: [
            { $eq: [{ $size: '$account' }, 0] },
            'none',
            { $cond: [{ $first: '$account.emailVerifiedAt' }, 'verified', 'unverified'] },
          ],
        },
        totalGiven: 1,
        payments: 1,
        activeMonthly: { $size: '$activeMonthly' },
        firstGiftAt: 1,
        lastGiftAt: 1,
      },
    },
  ];
  const filter = donorSearch(search);
  if (filter) stages.push({ $match: filter });
  const order =
    sort === 'lastGift'
      ? { lastGiftAt: -1, totalGiven: -1, email: 1 }
      : { totalGiven: -1, lastGiftAt: -1, email: 1 };
  stages.push({ $sort: order });
  return stages;
}

async function donorRows({ search, sort, skip = 0, limit = 0 }) {
  const page = limit ? [{ $skip: skip }, { $limit: limit }] : [];
  const [result] = await Donation.aggregate([
    ...donorRowsPipeline({ search, sort }),
    { $facet: { items: page.length ? page : [{ $match: {} }], total: [{ $count: 'n' }] } },
  ]);
  return { items: result.items, total: result.total[0] ? result.total[0].n : 0 };
}

// Month keys ("2026-01") for the `months` Sydney months that end with the month of `end`.
function monthKeys(end, months) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(end);
  let year = Number(parts.find((p) => p.type === 'year').value);
  let month = Number(parts.find((p) => p.type === 'month').value);
  const keys = [];
  for (let i = 0; i < months; i += 1) {
    keys.unshift(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return keys;
}

// Everything the CMS donations dashboard shows, for payments in [from, to).
async function dashboardStats({ from, to, months, latest }) {
  const range = { from, to };
  const end = to ? new Date(to.getTime() - 1) : new Date();
  const keys = monthKeys(end, months);
  const [firstYear, firstMonth] = keys[0].split('-').map(Number);
  const chartFrom = zonedMidnight(firstYear, firstMonth, 1);

  const [[facets], perMonthRows, active] = await Promise.all([
    Donation.aggregate([
      ...paymentPipeline({}, range),
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                raised: { $sum: '$amount' },
                payments: { $sum: 1 },
                emails: { $addToSet: '$donor.email' },
              },
            },
          ],
          byFund: [
            { $unwind: '$items' },
            {
              $group: {
                _id: '$items.fund',
                name: { $last: '$items.name' },
                amount: { $sum: '$items.amount' },
                payments: { $sum: 1 },
              },
            },
            { $sort: { amount: -1 } },
          ],
          byFrequency: [
            { $group: { _id: '$frequency', amount: { $sum: '$amount' }, payments: { $sum: 1 } } },
          ],
          latest: [{ $sort: { paidAt: -1 } }, { $limit: latest }],
        },
      },
    ]),
    Donation.aggregate([
      ...paymentPipeline({}, { from: chartFrom, to }),
      {
        $group: {
          _id: { $dateToString: { date: '$paidAt', format: '%Y-%m', timezone: TIME_ZONE } },
          amount: { $sum: '$amount' },
        },
      },
    ]),
    Donation.aggregate([
      { $match: ACTIVE_MONTHLY },
      { $group: { _id: null, count: { $sum: 1 }, income: { $sum: '$total' } } },
    ]),
  ]);

  const totals = facets.totals[0] || { raised: 0, payments: 0, emails: [] };
  const monthly = new Map(perMonthRows.map((row) => [row._id, row.amount]));
  const split = Object.fromEntries(facets.byFrequency.map((row) => [row._id, row]));
  return {
    totals: {
      raised: totals.raised,
      payments: totals.payments,
      donors: totals.emails.length,
      averageGift: totals.payments ? Math.round(totals.raised / totals.payments) : 0,
      activeMonthlyGifts: active[0] ? active[0].count : 0,
      monthlyIncome: active[0] ? active[0].income : 0,
    },
    perMonth: keys.map((month) => ({ month, amount: monthly.get(month) || 0 })),
    byFund: facets.byFund.map((row) => ({
      fund: String(row._id),
      name: row.name,
      amount: row.amount,
      payments: row.payments,
    })),
    byFrequency: {
      oneOff: split.one_off ? split.one_off.amount : 0,
      monthly: split.monthly ? split.monthly.amount : 0,
    },
    latest: facets.latest,
  };
}

// ---------------------------------------------------------------------------------------------
// Linking gifts to donor accounts (only verified emails, so nobody can claim someone else's)
// ---------------------------------------------------------------------------------------------

// Links every unlinked gift made with the donor's email, and picks up a Stripe customer id
// from them when the donor has none yet.
async function linkEarlierGifts(donor) {
  if (!donor.emailVerifiedAt) return 0;
  const result = await Donation.updateMany(
    { 'donor.email': donor.email, donorAccount: null },
    { $set: { donorAccount: donor._id } },
  );
  if (!donor.stripeCustomerId) {
    const withCustomer = await Donation.findOne({
      donorAccount: donor._id,
      stripeCustomerId: { $nin: ['', null] },
    }).sort({ paidAt: -1 });
    if (withCustomer) {
      await Donor.updateOne(
        { _id: donor._id, stripeCustomerId: { $in: ['', null] } },
        { $set: { stripeCustomerId: withCustomer.stripeCustomerId } },
      );
    }
  }
  return result.modifiedCount;
}

// A newly paid gift with no account: link it when a verified donor has that email.
async function linkPaidGift(donation) {
  if (donation.donorAccount) return donation;
  const donor = await Donor.findOne({
    email: donation.donor.email,
    emailVerifiedAt: { $ne: null },
  });
  if (!donor) return donation;
  const linked = await Donation.findOneAndUpdate(
    { _id: donation._id, donorAccount: null },
    { $set: { donorAccount: donor._id } },
    { returnDocument: 'after' },
  );
  if (!donor.stripeCustomerId && donation.stripeCustomerId) {
    await Donor.updateOne(
      { _id: donor._id, stripeCustomerId: { $in: ['', null] } },
      { $set: { stripeCustomerId: donation.stripeCustomerId } },
    );
  }
  return linked || donation;
}

module.exports = {
  ACTIVE_MONTHLY,
  paymentPipeline,
  paymentRows,
  pagedPaymentRows,
  sumPayments,
  financialYears,
  totalsByDonation,
  monthlyGifts,
  donorSummary,
  donorRows,
  dashboardStats,
  monthKeys,
  linkEarlierGifts,
  linkPaidGift,
};
