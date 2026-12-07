const PDFDocument = require('pdfkit');
const SiteSettings = require('../models/SiteSettings');
const logo = require('../assets/logo');
const { fyDisplay, parseFy } = require('../utils/financialYear');
const { BRAND_COLOR, SITE_NAME, TIME_ZONE } = require('../config/constants');

// Receipt and statement PDFs. Organisation details come from Site Settings > Receipts; anything
// left blank there is simply not printed. Dates are Sydney dates. Money is formatted from cents
// only here, at display time.

const GREY = '#666666';
const LINE = '#D9D9D9';
const PAGE_MARGIN = 50;

const money = (cents) =>
  (cents / 100).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });

const longDate = (date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(date));

const shortDate = (date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(date));

// The payment a receipt is for, from a donation document and optionally one of its renewals.
// Same shape as the rows of services/giving.js paymentPipeline.
function paymentFromDonation(donation, renewal = null) {
  return {
    donationId: donation._id,
    donor: donation.donor,
    inMemoryOf: donation.inMemoryOf || '',
    items: donation.items,
    frequency: donation.frequency,
    renewal: Boolean(renewal),
    invoice: renewal ? renewal.stripeInvoiceId : null,
    amount: renewal ? renewal.amount : donation.total,
    paidAt: renewal ? renewal.paidAt : donation.paidAt,
    receiptNumber: renewal ? renewal.receiptNumber : donation.receiptNumber,
    reference: renewal
      ? renewal.stripePaymentIntentId || renewal.stripeInvoiceId
      : donation.stripePaymentIntentId || donation.stripeSubscriptionId || donation.stripeSessionId,
  };
}

async function receiptSettings() {
  const settings = await SiteSettings.getSingleton();
  const receipts = (settings && settings.receipts) || {};
  return {
    legalName: receipts.legalName || '',
    abn: receipts.abn || '',
    address: receipts.address || '',
    taxStatement: receipts.taxStatement || '',
  };
}

function render(title, build) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: PAGE_MARGIN,
      info: { Title: title, Author: SITE_NAME },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      build(doc);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function drawLogo(doc, x, y, height) {
  const scale = height / logo.height;
  for (const path of logo.paths) {
    doc
      .save()
      .translate(x + path.x * scale, y + path.y * scale)
      .scale(scale)
      .path(path.d)
      .fill(BRAND_COLOR)
      .restore();
  }
}

// Logo on the left, organisation details on the right. Returns the y below the header.
function header(doc, org) {
  const top = PAGE_MARGIN;
  drawLogo(doc, PAGE_MARGIN, top, 40);
  const lines = [
    org.legalName,
    org.abn ? `ABN ${org.abn}` : '',
    ...String(org.address || '').split('\n'),
  ]
    .map((line) => line.trim())
    .filter(Boolean);
  doc.font('Helvetica').fontSize(9).fillColor(GREY);
  const width = 220;
  const x = doc.page.width - PAGE_MARGIN - width;
  let y = top;
  for (const line of lines) {
    doc.text(line, x, y, { width, align: 'right' });
    y = doc.y;
  }
  return Math.max(top + 56, y + 12);
}

function rule(doc, y) {
  doc
    .moveTo(PAGE_MARGIN, y)
    .lineTo(doc.page.width - PAGE_MARGIN, y)
    .lineWidth(0.5)
    .strokeColor(LINE)
    .stroke();
}

function labelValue(doc, rows, y) {
  const labelWidth = 150;
  const valueX = PAGE_MARGIN + labelWidth;
  const valueWidth = doc.page.width - PAGE_MARGIN - valueX;
  let cursor = y;
  for (const [label, value] of rows) {
    if (value === undefined || value === null || value === '') continue;
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor(GREY)
      .text(label, PAGE_MARGIN, cursor, {
        width: labelWidth - 10,
      });
    doc.font('Helvetica').fontSize(10).fillColor('#111111').text(String(value), valueX, cursor, {
      width: valueWidth,
    });
    cursor = Math.max(doc.y, cursor + 14) + 4;
  }
  return cursor;
}

function taxLine(doc, org, y) {
  if (!org.taxStatement) return y;
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(GREY)
    .text(org.taxStatement, PAGE_MARGIN, y + 16, {
      width: doc.page.width - PAGE_MARGIN * 2,
    });
  return doc.y;
}

// One receipt for one payment (a one off gift, the first monthly payment, or a renewal).
async function receiptPdf(payment) {
  const org = await receiptSettings();
  return render(`Receipt ${payment.receiptNumber}`, (doc) => {
    let y = header(doc, org);
    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor('#111111')
      .text('Donation receipt', PAGE_MARGIN, y);
    y = doc.y + 12;
    y = labelValue(
      doc,
      [
        ['Receipt number', payment.receiptNumber],
        ['Date paid', longDate(payment.paidAt)],
        ['Donor', payment.donor.name],
        ['Email', payment.donor.email],
        ...(payment.inMemoryOf ? [['In memory of', payment.inMemoryOf]] : []),
        ['Gift', payment.frequency === 'monthly' ? 'Monthly' : 'One off'],
        ['Payment reference', payment.reference],
      ],
      y,
    );

    y += 10;
    rule(doc, y);
    y += 10;
    const amountX = doc.page.width - PAGE_MARGIN - 120;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#111111');
    doc.text('Fund', PAGE_MARGIN, y);
    doc.text('Amount', amountX, y, { width: 120, align: 'right' });
    y = doc.y + 6;
    doc.font('Helvetica').fontSize(10);
    for (const item of payment.items) {
      doc.text(item.name, PAGE_MARGIN, y, { width: amountX - PAGE_MARGIN - 10 });
      doc.text(money(item.amount), amountX, y, { width: 120, align: 'right' });
      y = doc.y + 4;
    }
    rule(doc, y + 2);
    y += 10;
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text('Total', PAGE_MARGIN, y);
    doc.text(money(payment.amount), amountX, y, { width: 120, align: 'right' });
    y = doc.y;
    y = taxLine(doc, org, y);

    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(GREY)
      .text(
        `Thank you for supporting ${SITE_NAME}. Please keep this receipt for your records.`,
        PAGE_MARGIN,
        y + 16,
        {
          width: doc.page.width - PAGE_MARGIN * 2,
        },
      );
  });
}

// Every paid payment of one donor in one financial year, refunds left out.
async function statementPdf({ name, email, fy, payments }) {
  const org = await receiptSettings();
  const { start, end } = parseFy(fy);
  const lastDay = new Date(end.getTime() - 1);
  const total = payments.reduce((sum, payment) => sum + payment.amount, 0);

  return render(`Statement ${fy}`, (doc) => {
    let y = header(doc, org);
    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor('#111111')
      .text('Statement of giving', PAGE_MARGIN, y);
    y = doc.y + 4;
    doc
      .font('Helvetica')
      .fontSize(11)
      .fillColor(GREY)
      .text(
        `Financial year ${fyDisplay(fy)}: ${longDate(start)} to ${longDate(lastDay)}`,
        PAGE_MARGIN,
        y,
      );
    y = doc.y + 12;
    y = labelValue(
      doc,
      [
        ['Donor', name],
        ['Email', email],
        ['Issued', longDate(new Date())],
      ],
      y,
    );

    const cols = { date: PAGE_MARGIN, receipt: PAGE_MARGIN + 75, funds: PAGE_MARGIN + 205 };
    const amountWidth = 90;
    const amountX = doc.page.width - PAGE_MARGIN - amountWidth;
    const fundsWidth = amountX - cols.funds - 10;
    const tableHeader = (top) => {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
      doc.text('Date', cols.date, top);
      doc.text('Receipt number', cols.receipt, top);
      doc.text('Funds', cols.funds, top);
      doc.text('Amount', amountX, top, { width: amountWidth, align: 'right' });
      rule(doc, top + 14);
      return top + 20;
    };

    y = tableHeader(y + 10);
    doc.font('Helvetica').fontSize(9).fillColor('#111111');
    if (!payments.length) {
      doc.text('No gifts in this financial year.', PAGE_MARGIN, y);
      y = doc.y + 6;
    }
    for (const payment of payments) {
      const funds = payment.items.map((item) => item.name).join(', ');
      const height = doc.heightOfString(funds, { width: fundsWidth });
      if (y + height > doc.page.height - PAGE_MARGIN - 60) {
        doc.addPage();
        y = tableHeader(PAGE_MARGIN);
        doc.font('Helvetica').fontSize(9).fillColor('#111111');
      }
      doc.text(shortDate(payment.paidAt), cols.date, y);
      doc.text(payment.receiptNumber || '', cols.receipt, y);
      doc.text(funds, cols.funds, y, { width: fundsWidth });
      doc.text(money(payment.amount), amountX, y, { width: amountWidth, align: 'right' });
      y += Math.max(height, 12) + 6;
    }
    rule(doc, y);
    y += 8;
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text('Total', PAGE_MARGIN, y);
    doc.text(money(total), amountX - 30, y, { width: amountWidth + 30, align: 'right' });
    y = doc.y;
    taxLine(doc, org, y);
  });
}

// Sends a PDF as a download. Never cached: receipts are private.
function sendPdf(res, filename, buffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.set('Cache-Control', 'no-store');
  res.send(buffer);
}

module.exports = {
  sendPdf,
  receiptPdf,
  statementPdf,
  paymentFromDonation,
  money,
  longDate,
  receiptFilename: (payment) => `receipt-${payment.receiptNumber || 'isra'}.pdf`,
  statementFilename: (fy) => `isra-statement-${fy}.pdf`,
};
