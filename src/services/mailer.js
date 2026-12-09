const { getTransport } = require('../config/email');
const SiteSettings = require('../models/SiteSettings');
const {
  BRAND_COLOR,
  SITE_NAME,
  DEFAULT_EMAIL_FROM_NAME,
  LOCAL_FRONTEND_URL,
  DONOR_CODE_TTL_MS,
  TIME_ZONE,
} = require('../config/constants');
const { receiptPdf, receiptFilename, paymentFromDonation } = require('./receiptPdf');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMoney(cents, currency) {
  return `${(cents / 100).toFixed(2)} ${String(currency).toUpperCase()}`;
}

// [[label, value], ...] -> a simple two column table.
function rowsTable(rows) {
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:8px 12px 8px 0;color:#666;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td>` +
        `<td style="padding:8px 0;color:#111">${escapeHtml(value).replace(/\n/g, '<br>')}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:15px">${body}</table>`;
}

// The one branded template used by every email.
function renderTemplate({ heading, intro = '', contentHtml = '', footer = '', logoUrl = '' }) {
  const siteUrl = (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, '');
  const logo = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" alt="${SITE_NAME}" height="48" style="display:block;height:48px;border:0">`
    : `<span style="font-size:22px;font-weight:700;color:#fff;letter-spacing:.04em">${SITE_NAME}</span>`;
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:#F4F4F4;font-family:Figtree,Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F4F4;padding:32px 12px">
      <tr><td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden">
          <tr><td style="background:${BRAND_COLOR};padding:24px 32px">${logo}</td></tr>
          <tr><td style="padding:32px">
            <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#111">${escapeHtml(heading)}</h1>
            ${intro ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#333">${escapeHtml(intro)}</p>` : ''}
            ${contentHtml}
          </td></tr>
          <tr><td style="padding:20px 32px;background:#fafafa;border-top:1px solid #D9D9D9;font-size:12px;line-height:1.6;color:#666">
            ${footer ? `${escapeHtml(footer)}<br>` : ''}
            <a href="${escapeHtml(siteUrl)}" style="color:${BRAND_COLOR};text-decoration:none">${SITE_NAME}</a>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

// Sends one email. Never throws: returns 'sent', 'failed' or 'skipped' (SMTP not configured,
// or nobody to send to) so the caller can store it as emailStatus.
async function sendMail({ to, subject, replyTo, attachments, ...template }) {
  const recipients = [].concat(to || []).filter(Boolean);
  const transport = getTransport();
  if (!transport || !recipients.length) {
    console.log(
      `Email skipped (${transport ? 'no recipients' : 'SMTP not configured'}): ${subject}`,
    );
    return 'skipped';
  }
  try {
    const settings = await SiteSettings.getSingleton();
    const fromName = settings.emailFromName || DEFAULT_EMAIL_FROM_NAME;
    await transport.sendMail({
      from: { name: fromName, address: process.env.SMTP_USER },
      to: recipients,
      replyTo: replyTo || undefined,
      subject,
      html: renderTemplate({ ...template, logoUrl: settings.logo }),
      ...(attachments && attachments.length ? { attachments } : {}),
    });
    return 'sent';
  } catch (err) {
    console.error(`Email failed (${subject}):`, err.message);
    return 'failed';
  }
}

function submissionRows(form, data) {
  const rows = form.fields
    .filter((field) => data[field.name] !== undefined && data[field.name] !== '')
    .map((field) => {
      const value = data[field.name];
      const shown = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;
      return [field.label || field.name, Array.isArray(shown) ? shown.join(', ') : shown];
    });
  return rows;
}

function findSubmitterEmail(form, data) {
  const field = form.fields.find((f) => f.type === 'email' && data[f.name]);
  return field ? String(data[field.name]) : '';
}

// Notification to the recipients set on the form (or the Site Settings default).
async function sendFormNotification(form, submission) {
  const settings = await SiteSettings.getSingleton();
  const to = form.recipients.length ? form.recipients : [settings.defaultNotificationEmail];
  return sendMail({
    to,
    replyTo: findSubmitterEmail(form, submission.data),
    subject: `New submission: ${form.name}`,
    heading: `New ${form.name} submission`,
    intro: submission.pagePath ? `Submitted from ${submission.pagePath}` : '',
    contentHtml: rowsTable(submissionRows(form, submission.data)),
    footer: 'You are receiving this because you are a recipient of this form.',
  });
}

// Optional confirmation to the person who submitted.
async function sendFormConfirmation(form, submission) {
  const to = findSubmitterEmail(form, submission.data);
  if (!form.sendConfirmation || !to) return 'skipped';
  return sendMail({
    to,
    subject: `We received your ${form.name} submission`,
    heading: 'Thank you',
    intro: form.successMessage,
    contentHtml: rowsTable(submissionRows(form, submission.data)),
  });
}

const sydneyDate = (date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(date));

// Receipt email for one payment: a new gift (first payment) or a monthly renewal. Each payment
// has its own receipt number, and the receipt PDF is attached. A failed PDF is logged and the
// email still goes; the caller stores the returned status as emailStatus.
async function sendDonationReceipt(donation, { renewal = null } = {}) {
  const payment = paymentFromDonation(donation, renewal);
  const rows = [
    ['Receipt number', payment.receiptNumber],
    ['Date', sydneyDate(payment.paidAt || new Date())],
    ['Donor', donation.donor.name],
    ...(donation.inMemoryOf ? [['In memory of', donation.inMemoryOf]] : []),
    ['Frequency', donation.frequency === 'monthly' ? 'Monthly' : 'One off'],
    ...donation.items.map((item) => [item.name, formatMoney(item.amount, donation.currency)]),
    ['Total', formatMoney(payment.amount, donation.currency)],
  ];

  let attachments = [];
  try {
    const pdf = await receiptPdf(payment);
    attachments = [
      { filename: receiptFilename(payment), content: pdf, contentType: 'application/pdf' },
    ];
  } catch (err) {
    console.error(`Receipt PDF failed (${payment.receiptNumber}):`, err.message);
  }

  return sendMail({
    to: donation.donor.email,
    subject: `Your donation receipt ${payment.receiptNumber}`,
    heading: 'Thank you for your donation',
    intro: renewal
      ? 'Your monthly gift has been received. Your receipt is attached.'
      : 'Your generosity supports the work of ISRA Academy. Your receipt is attached.',
    contentHtml: rowsTable(rows),
    footer: 'Please keep this email for your records.',
    attachments,
  });
}

const MONTHLY_EMAILS = {
  paused: {
    subject: 'Your monthly gift is paused',
    heading: 'Your monthly gift is paused',
    intro:
      'We will not charge your card while your gift is paused. You can resume it at any time from your donor account.',
  },
  resumed: {
    subject: 'Your monthly gift has resumed',
    heading: 'Your monthly gift has resumed',
    intro:
      'Thank you. Your monthly gift is active again and will be charged on the next payment date.',
  },
  cancelled: {
    subject: 'Your monthly gift is cancelled',
    heading: 'Your monthly gift is cancelled',
    intro:
      'Your monthly gift has been cancelled and your card will not be charged again. Thank you for your support.',
  },
};

// Confirms a change to a monthly gift (paused, resumed or cancelled).
async function sendMonthlyGiftChange(donation, change) {
  const copy = MONTHLY_EMAILS[change];
  const rows = [
    ['Funds', donation.items.map((item) => item.name).join(', ')],
    ['Amount per month', formatMoney(donation.total, donation.currency)],
    ...(change === 'resumed' && donation.nextPaymentAt
      ? [['Next payment', sydneyDate(donation.nextPaymentAt)]]
      : []),
  ];
  const siteUrl = (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, '');
  return sendMail({
    to: donation.donor.email,
    subject: copy.subject,
    heading: copy.heading,
    intro: copy.intro,
    contentHtml:
      rowsTable(rows) +
      `<p style="margin:24px 0 0;font-size:15px"><a href="${escapeHtml(siteUrl)}/donor/monthly" style="color:${BRAND_COLOR}">Manage your monthly giving</a></p>`,
  });
}

const DONOR_CODE_EMAILS = {
  verify: {
    subject: 'Your ISRA Academy verification code',
    heading: 'Confirm your email',
    intro: 'Enter this code to confirm your email and finish setting up your donor account.',
  },
  reset: {
    subject: 'Your ISRA Academy password reset code',
    heading: 'Reset your password',
    intro: 'Enter this code to choose a new password for your donor account.',
  },
};

// Only on a developer machine: not production, and the frontend is local (Render does not set
// NODE_ENV by itself, so the frontend URL is the reliable signal).
function isLocalMachine() {
  const frontend = process.env.FRONTEND_URL || LOCAL_FRONTEND_URL;
  return (
    process.env.NODE_ENV !== 'production' &&
    /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(`${frontend}/`)
  );
}

// Verify or reset code for a donor account. When SMTP is not configured on a developer machine,
// the code is printed to the server console so the flow can be tested locally.
async function sendDonorCode(donor, code, purpose) {
  const copy = DONOR_CODE_EMAILS[purpose];
  if (!getTransport() && isLocalMachine()) {
    console.log(`[dev] Donor ${purpose} code for ${donor.email}: ${code}`);
  }
  return sendMail({
    to: donor.email,
    subject: copy.subject,
    heading: copy.heading,
    intro: copy.intro,
    contentHtml: `<p style="margin:0 0 20px;font-size:32px;font-weight:700;letter-spacing:.3em;color:#111">${escapeHtml(code)}</p>`,
    footer: `This code expires in ${DONOR_CODE_TTL_MS / 60000} minutes. If you did not ask for it, you can ignore this email.`,
  });
}

module.exports = {
  sendDonorCode,
  renderTemplate,
  sendMail,
  sendFormNotification,
  sendFormConfirmation,
  sendDonationReceipt,
  sendMonthlyGiftChange,
  formatMoney,
};
