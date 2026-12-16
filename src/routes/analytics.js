const crypto = require('crypto');
const express = require('express');
const { Router } = express;
const AnalyticsEvent = require('../models/AnalyticsEvent');
const Donation = require('../models/Donation');
const Form = require('../models/Form');
const FormSubmission = require('../models/FormSubmission');
const { isTestMode } = require('../config/stripe');
const { requirePermission } = require('../middleware/auth');
const { z } = require('../middleware/validate');
const { trackLimiter } = require('../middleware/rateLimit');
const { createError } = require('../utils/httpError');
const { dateRange } = require('../utils/dateRange');
const { zonedParts } = require('../utils/financialYear');
const { ACTIVE_MONTHLY, paymentPipeline, sumPayments } = require('../services/giving');
const {
  ANALYTICS_EVENT_TYPES,
  ANALYTICS_SKIP_PATHS,
  ANALYTICS_BOT_AGENTS,
  ANALYTICS_DONATE_PATH,
  ANALYTICS_TOP,
  FORM_GROUPS,
  FORM_GROUP_DEFAULTS,
  LOCAL_FRONTEND_URL,
  TIME_ZONE,
} = require('../config/constants');

// The site's own engagement tracker. The public site sends page views and clicks here (no
// cookies, no personal data); the CMS reads them back as KPIs next to the giving and enquiry
// figures it already holds.

const frontendUrl = () => (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, '');
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

// The path alone: no query string or hash (they can hold emails or tokens), no trailing slash.
function cleanPath(value) {
  const path = String(value).split(/[?#]/)[0].slice(0, 300);
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

// A link target without its query string: the host and path, or the path on this site.
function cleanTarget(value) {
  try {
    const url = new URL(value, frontendUrl());
    const own = hostOf(url.href) === hostOf(frontendUrl());
    return (own ? url.pathname : `${url.hostname.replace(/^www\./, '')}${url.pathname}`).slice(
      0,
      300,
    );
  } catch {
    return '';
  }
}

function deviceOf(agent) {
  if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(agent)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(agent)) return 'mobile';
  return 'desktop';
}

// A one way hash of the address and browser that changes every Sydney day, so a visitor can be
// counted once a day but never followed from one day to the next or identified.
function visitorOf(req, agent) {
  const { year, month, day } = zonedParts(new Date());
  return crypto
    .createHmac('sha256', process.env.JWT_SECRET || 'isra-analytics')
    .update(`${year}-${month}-${day}|${req.ip}|${agent}`)
    .digest('hex')
    .slice(0, 16);
}

const trackSchema = z.object({
  type: z.enum(ANALYTICS_EVENT_TYPES),
  path: z.string().trim().startsWith('/').max(2000),
  label: z.string().max(500).optional(),
  target: z.string().max(2000).optional(),
  referrer: z.string().max(2000).optional(),
});

// ---------------------------------------------------------------------------------------------
// Public: POST /api/track
// ---------------------------------------------------------------------------------------------

const publicRouter = Router();

// The tracker sends text/plain (navigator.sendBeacon cannot send JSON to another origin
// without a preflight), so the body is read as text here and parsed.
publicRouter.post(
  '/',
  trackLimiter,
  express.text({ type: 'text/plain', limit: '4kb' }),
  async (req, res) => {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        throw createError(400, 'Invalid event');
      }
    }
    const parsed = trackSchema.safeParse(body ?? {});
    if (!parsed.success) throw createError(400, 'Invalid event');
    const event = parsed.data;

    // Left out without an error: robots, browsers that ask not to be tracked, private screens
    // and other sites posting here.
    const agent = req.get('user-agent') || '';
    const origin = req.get('origin');
    const path = cleanPath(event.path);
    const skip =
      !agent ||
      ANALYTICS_BOT_AGENTS.test(agent) ||
      req.get('dnt') === '1' ||
      req.get('sec-gpc') === '1' ||
      ANALYTICS_SKIP_PATHS.test(path) ||
      (origin && origin.replace(/\/+$/, '') !== frontendUrl());
    if (skip) return res.status(204).end();

    const referrer = event.type === 'pageview' && event.referrer ? hostOf(event.referrer) : '';
    await AnalyticsEvent.create({
      type: event.type,
      path,
      label:
        event.type === 'pageview'
          ? ''
          : (event.label || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      target: event.type === 'pageview' || !event.target ? '' : cleanTarget(event.target),
      referrer: referrer && referrer !== hostOf(frontendUrl()) ? referrer.slice(0, 120) : '',
      visitor: visitorOf(req, agent),
      device: deviceOf(agent),
    });
    res.status(204).end();
  },
);

// ---------------------------------------------------------------------------------------------
// Admin: GET /api/admin/analytics/stats
// ---------------------------------------------------------------------------------------------

const adminRouter = Router();
adminRouter.use(requirePermission('analytics'));

const groupOf = (form) => form.group || FORM_GROUP_DEFAULTS[form.key] || 'general';

const range = (field, { from, to }) =>
  from || to ? { [field]: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } } : {};

const distinctCount = { $size: '$visitors' };

// Every Sydney day from the first to the last, as 2026-12-16, at most `max` of them.
function dayKeys(first, last, max = 400) {
  const start = zonedParts(first);
  const end = zonedParts(last);
  const endKey = Date.UTC(end.year, end.month - 1, end.day);
  const keys = [];
  for (let i = 0; keys.length < max; i += 1) {
    const time = Date.UTC(start.year, start.month - 1, start.day + i);
    if (time > endKey) break;
    keys.push(new Date(time).toISOString().slice(0, 10));
  }
  return keys.slice(-max);
}

async function trafficStats(match) {
  const [facets] = await AnalyticsEvent.aggregate([
    { $match: { ...match, type: 'pageview' } },
    {
      $facet: {
        totals: [
          { $group: { _id: null, pageviews: { $sum: 1 }, visitors: { $addToSet: '$visitor' } } },
          { $project: { pageviews: 1, visitors: distinctCount } },
        ],
        first: [{ $sort: { at: 1 } }, { $limit: 1 }, { $project: { at: 1 } }],
        perDay: [
          {
            $group: {
              _id: { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: TIME_ZONE } },
              pageviews: { $sum: 1 },
              visitors: { $addToSet: '$visitor' },
            },
          },
          { $project: { pageviews: 1, visitors: distinctCount } },
        ],
        topPages: [
          { $group: { _id: '$path', pageviews: { $sum: 1 }, visitors: { $addToSet: '$visitor' } } },
          { $project: { pageviews: 1, visitors: distinctCount } },
          { $sort: { pageviews: -1, _id: 1 } },
          { $limit: ANALYTICS_TOP },
        ],
        referrers: [
          { $match: { referrer: { $ne: '' } } },
          { $group: { _id: '$referrer', visitors: { $addToSet: '$visitor' } } },
          { $project: { visitors: distinctCount } },
          { $sort: { visitors: -1, _id: 1 } },
          { $limit: ANALYTICS_TOP },
        ],
        devices: [
          { $group: { _id: '$device', visitors: { $addToSet: '$visitor' } } },
          { $project: { visitors: distinctCount } },
        ],
        donate: [
          { $match: { path: ANALYTICS_DONATE_PATH } },
          { $group: { _id: null, visitors: { $addToSet: '$visitor' } } },
          { $project: { visitors: distinctCount } },
        ],
      },
    },
  ]);
  return facets;
}

async function clickStats(match) {
  const [facets] = await AnalyticsEvent.aggregate([
    { $match: { ...match, type: { $in: ['cta', 'download', 'outbound'] } } },
    {
      $facet: {
        counts: [{ $group: { _id: '$type', count: { $sum: 1 } } }],
        top: [
          {
            $group: {
              _id: { type: '$type', label: '$label', target: '$target' },
              count: { $sum: 1 },
            },
          },
          { $sort: { count: -1 } },
          { $limit: ANALYTICS_TOP * 3 },
        ],
      },
    },
  ]);
  const counts = Object.fromEntries(facets.counts.map((row) => [row._id, row.count]));
  return {
    cta: counts.cta || 0,
    download: counts.download || 0,
    outbound: counts.outbound || 0,
    top: facets.top.slice(0, ANALYTICS_TOP).map((row) => ({ ...row._id, count: row.count })),
  };
}

async function enquiryStats(match) {
  const [rows, forms] = await Promise.all([
    FormSubmission.aggregate([{ $match: match }, { $group: { _id: '$form', count: { $sum: 1 } } }]),
    Form.find({}, 'key name group').lean(),
  ]);
  const byId = new Map(forms.map((form) => [String(form._id), form]));
  const byGroup = Object.fromEntries(FORM_GROUPS.map((group) => [group, 0]));
  const byForm = rows
    .map((row) => {
      const form = byId.get(String(row._id));
      if (!form) return null;
      const group = groupOf(form);
      byGroup[group] += row.count;
      return { id: String(form._id), key: form.key, name: form.name, group, count: row.count };
    })
    .filter(Boolean)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // Event registrations through the site's own forms, per event page.
  const eventForms = forms.filter((form) => groupOf(form) === 'event').map((form) => form._id);
  // Unread submissions now (newsletter sign ups need no reply), whatever the range.
  const actionForms = forms
    .filter((form) => groupOf(form) !== 'newsletter')
    .map((form) => form._id);
  const [eventPages, unread] = await Promise.all([
    FormSubmission.aggregate([
      { $match: { ...match, form: { $in: eventForms } } },
      { $group: { _id: '$pagePath', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: ANALYTICS_TOP },
    ]),
    FormSubmission.countDocuments({ read: false, form: { $in: actionForms } }),
  ]);

  return {
    total: byForm.reduce((sum, row) => sum + row.count, 0),
    byGroup,
    byForm,
    eventPages: eventPages.map((row) => ({ path: row._id || '', count: row.count })),
    unread,
  };
}

async function givingStats(from, to) {
  const created = range('createdAt', { from, to });
  const [checkouts, completed, payments, monthlyDonors, perDay] = await Promise.all([
    Donation.countDocuments(created),
    Donation.countDocuments({ ...created, status: { $in: ['paid', 'refunded'] } }),
    sumPayments({}, { from, to }),
    Donation.distinct('donor.email', ACTIVE_MONTHLY),
    // Paid money per Sydney day, for the trend beside the total.
    Donation.aggregate([
      ...paymentPipeline({}, { from, to }),
      {
        $group: {
          _id: { $dateToString: { date: '$paidAt', format: '%Y-%m-%d', timezone: TIME_ZONE } },
          amount: { $sum: '$amount' },
        },
      },
    ]),
  ]);
  return {
    perDayRows: perDay,
    firstPaidAt: payments.firstAt,
    checkouts,
    completed,
    raised: payments.total,
    payments: payments.count,
    donors: payments.donors,
    activeMonthlyDonors: monthlyDonors.length,
  };
}

// Everything the CMS analytics screen shows for [from, to): visits from the tracker, the giving
// funnel, and enquiries by form group. Dates are Sydney days, as on the donations dashboard.
adminRouter.get('/stats', async (req, res) => {
  const { from, to } = dateRange(req.query);
  if (from && to && from >= to) throw createError(400, 'from must be before to');
  const at = range('at', { from, to });

  const [traffic, clicks, enquiries, giving] = await Promise.all([
    trafficStats(at),
    clickStats(at),
    enquiryStats(range('createdAt', { from, to })),
    givingStats(from, to),
  ]);

  const totals = traffic.totals[0] || { pageviews: 0, visitors: 0 };
  const perDay = new Map(traffic.perDay.map((row) => [row._id, row]));
  const raisedPerDay = new Map(giving.perDayRows.map((row) => [row._id, row.amount]));
  const firstVisit = traffic.first[0] && traffic.first[0].at;
  const firstDay =
    from || [firstVisit, giving.firstPaidAt].filter(Boolean).sort((a, b) => a - b)[0] || undefined;
  const lastDay = new Date(Math.min(Date.now(), to ? to.getTime() - 1 : Date.now()));
  const days = firstDay ? dayKeys(firstDay, lastDay) : [];

  res.json({
    stats: {
      traffic: {
        visitors: totals.visitors,
        pageviews: totals.pageviews,
        perDay: days.map((day) => ({
          day,
          visitors: perDay.get(day)?.visitors || 0,
          pageviews: perDay.get(day)?.pageviews || 0,
        })),
        topPages: traffic.topPages.map((row) => ({
          path: row._id,
          pageviews: row.pageviews,
          visitors: row.visitors,
        })),
        referrers: traffic.referrers.map((row) => ({ host: row._id, visitors: row.visitors })),
        devices: Object.fromEntries(
          ['mobile', 'tablet', 'desktop'].map((device) => [
            device,
            traffic.devices.find((row) => row._id === device)?.visitors || 0,
          ]),
        ),
      },
      clicks,
      giving: {
        checkouts: giving.checkouts,
        completed: giving.completed,
        raised: giving.raised,
        payments: giving.payments,
        donors: giving.donors,
        activeMonthlyDonors: giving.activeMonthlyDonors,
        donatePageVisitors: traffic.donate[0]?.visitors || 0,
        perDay: days.map((day) => ({ day, amount: raisedPerDay.get(day) || 0 })),
      },
      enquiries,
    },
    range: { from: from || null, to: to || null },
    testMode: isTestMode(),
  });
});

module.exports = { publicRouter, adminRouter };
