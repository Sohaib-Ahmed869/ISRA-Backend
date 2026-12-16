const { Schema, model } = require('mongoose');
const {
  ANALYTICS_EVENT_TYPES,
  ANALYTICS_DEVICES,
  ANALYTICS_RETENTION_DAYS,
} = require('../config/constants');

// One page view or click on the public site, from the site's own tracker (routes/analytics.js).
// No cookies and no personal data: `visitor` is a one way hash that changes every Sydney day,
// and only the referring site's host is kept. Events delete themselves after the retention time.
const analyticsEventSchema = new Schema(
  {
    type: { type: String, enum: ANALYTICS_EVENT_TYPES, required: true },
    path: { type: String, required: true },
    // Clicks: the link's words and where it goes.
    label: { type: String, default: '' },
    target: { type: String, default: '' },
    // Page views: the host of the site the visitor came from, when it is another site.
    referrer: { type: String, default: '' },
    visitor: { type: String, required: true },
    device: { type: String, enum: ANALYTICS_DEVICES, default: 'desktop' },
    at: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

analyticsEventSchema.index({ at: 1 }, { expireAfterSeconds: ANALYTICS_RETENTION_DAYS * 86400 });
analyticsEventSchema.index({ type: 1, at: 1 });

module.exports = model('AnalyticsEvent', analyticsEventSchema);
