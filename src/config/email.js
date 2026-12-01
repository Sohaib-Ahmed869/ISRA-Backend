const nodemailer = require('nodemailer');

// Gmail SMTP. Host and port are constants, only the address and app password come from env.
const SMTP_HOST = 'smtp.gmail.com';
const SMTP_PORT = 465;
const SMTP_SECURE = true;

let transport = null;
let transportUser = null;

// Returns a Nodemailer transport, or null when SMTP_USER / SMTP_PASS are not set.
function getTransport() {
  const { SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_USER || !SMTP_PASS) return null;
  if (!transport || transportUser !== SMTP_USER) {
    transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
    transportUser = SMTP_USER;
  }
  return transport;
}

// Tests replace the transport so no real email is sent.
function setTransport(fake) {
  transport = fake;
  transportUser = fake ? process.env.SMTP_USER : null;
}

module.exports = { SMTP_HOST, SMTP_PORT, SMTP_SECURE, getTransport, setTransport };
