const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const Donor = require('../models/Donor');
const {
  BCRYPT_ROUNDS,
  DONOR_CODE_LENGTH,
  DONOR_CODE_TTL_MS,
  DONOR_CODE_MAX_ATTEMPTS,
} = require('../config/constants');

const CODE_FIELDS = '+codeHash +codePurpose +codeExpiresAt +codeAttempts';
const CLEARED = { codeHash: null, codePurpose: null, codeExpiresAt: null, codeAttempts: 0 };

function newCode() {
  return String(crypto.randomInt(0, 10 ** DONOR_CODE_LENGTH)).padStart(DONOR_CODE_LENGTH, '0');
}

// Creates a new code for `purpose` ('verify' or 'reset'), replacing any earlier one, and returns
// it in plain text so it can be emailed. Only the hash is stored.
async function issueCode(donorId, purpose) {
  const code = newCode();
  await Donor.updateOne(
    { _id: donorId },
    {
      $set: {
        codeHash: await bcrypt.hash(code, BCRYPT_ROUNDS),
        codePurpose: purpose,
        codeExpiresAt: new Date(Date.now() + DONOR_CODE_TTL_MS),
        codeAttempts: 0,
      },
    },
  );
  return code;
}

// True when `code` is the donor's live code for `purpose`. Each check uses up one attempt; after
// the last failed attempt, or on success, the code is cleared and cannot be used again.
async function checkCode(donorId, purpose, code) {
  // Take an attempt atomically, so parallel guesses cannot go past the limit.
  const donor = await Donor.findOneAndUpdate(
    {
      _id: donorId,
      codePurpose: purpose,
      codeHash: { $ne: null },
      codeExpiresAt: { $gt: new Date() },
      codeAttempts: { $lt: DONOR_CODE_MAX_ATTEMPTS },
    },
    { $inc: { codeAttempts: 1 } },
    { returnDocument: 'after' },
  ).select(CODE_FIELDS);
  if (!donor) return false;

  const ok = await bcrypt.compare(String(code), donor.codeHash);
  if (ok || donor.codeAttempts >= DONOR_CODE_MAX_ATTEMPTS) {
    await Donor.updateOne({ _id: donorId }, { $set: CLEARED });
  }
  return ok;
}

module.exports = { issueCode, checkCode };
