// Brings donations recorded before the donor portal up to date. Safe to run twice.
//
//   npm run migrate:donor-portal
//
// - A paid monthly gift with no subscriptionStatus becomes active.
// - A monthly gift that the old webhook marked status "cancelled" goes back to "paid" (its
//   payments were real) with subscriptionStatus "cancelled".
// - Every renewal without a receipt number gets one. Its email status is left as it is (the
//   old code never recorded it).
require('dotenv').config({ quiet: true });

const mongoose = require('mongoose');
const { connectDb } = require('../src/config/db');
const Donation = require('../src/models/Donation');
const { buildRenewalReceiptNumber } = require('../src/services/donations');

async function migrateDonorPortal() {
  const active = await Donation.updateMany(
    {
      frequency: 'monthly',
      status: 'paid',
      paidAt: { $ne: null },
      subscriptionStatus: { $in: [null, undefined] },
    },
    { $set: { subscriptionStatus: 'active' } },
  );

  const cancelled = await Donation.updateMany(
    { frequency: 'monthly', status: 'cancelled', paidAt: { $ne: null } },
    { $set: { status: 'paid', subscriptionStatus: 'cancelled', nextPaymentAt: null } },
  );

  let renewals = 0;
  const withRenewals = await Donation.find({
    renewals: {
      $elemMatch: { $or: [{ receiptNumber: { $exists: false } }, { receiptNumber: '' }] },
    },
  });
  for (const donation of withRenewals) {
    for (const renewal of donation.renewals) {
      if (renewal.receiptNumber) continue;
      renewal.receiptNumber = buildRenewalReceiptNumber(
        renewal.stripeInvoiceId,
        renewal.paidAt || donation.updatedAt,
      );
      renewals += 1;
    }
    await donation.save();
  }

  return {
    activated: active.modifiedCount,
    cancelledFixed: cancelled.modifiedCount,
    renewalReceipts: renewals,
  };
}

async function main() {
  await connectDb();
  const result = await migrateDonorPortal();
  console.log(
    `Monthly gifts set active: ${result.activated}. Cancelled gifts fixed: ${result.cancelledFixed}. Renewal receipt numbers added: ${result.renewalReceipts}.`,
  );
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('migrate:donor-portal failed:', err.message);
    process.exit(1);
  });
}

module.exports = { migrateDonorPortal };
