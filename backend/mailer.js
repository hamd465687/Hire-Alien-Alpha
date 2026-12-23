/* =====================================================================
   mailer.js
   Real transactional email, with honest behaviour when it is not
   configured.

   The design rule here: NEVER pretend an email was sent. If SMTP is
   not configured, this logs the exact link to the server console and
   reports back that it did not send, so during local testing you can
   still complete a password reset by copying the link — and in
   production you find out immediately that mail is broken, rather than
   discovering it from a locked-out customer weeks later.

   Configure in backend/.env:
     SMTP_HOST=smtp.yourprovider.com
     SMTP_PORT=587
     SMTP_USER=you@yourdomain.com
     SMTP_PASS=your-smtp-password
     MAIL_FROM="HireAlien <noreply@yourdomain.com>"
===================================================================== */

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch {
  // Dependency not installed — handled gracefully below.
}

function isConfigured() {
  return !!(nodemailer && process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

let transporter = null;
function getTransporter() {
  if (!isConfigured()) return null;
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: (parseInt(process.env.SMTP_PORT, 10) || 587) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  return transporter;
}

/* Returns { sent: boolean, reason?: string }. Never throws — a mail
   outage must not take down the request that triggered it. */
async function sendMail({ to, subject, text, html }) {
  if (!isConfigured()) {
    console.warn(
      `[mailer] NOT CONFIGURED — email to ${to} was not sent.\n` +
      `[mailer] Subject: ${subject}\n` +
      `[mailer] ---- message body below (use this to continue testing locally) ----\n${text}\n` +
      `[mailer] ---- end ----`
    );
    return { sent: false, reason: 'SMTP is not configured on this server.' };
  }
  try {
    await getTransporter().sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to, subject, text, html: html || undefined,
    });
    console.log(`[mailer] Sent "${subject}" to ${to}`);
    return { sent: true };
  } catch (err) {
    console.error(`[mailer] FAILED to send "${subject}" to ${to}:`, err.message);
    return { sent: false, reason: err.message };
  }
}

function sendPasswordReset(to, resetUrl) {
  const text =
    `Someone asked to reset the password for your HireAlien account.\n\n` +
    `Reset it here (this link works once and expires in 1 hour):\n${resetUrl}\n\n` +
    `If this wasn't you, ignore this email — your password has not changed.`;
  const html =
    `<p>Someone asked to reset the password for your HireAlien account.</p>` +
    `<p><a href="${resetUrl}">Reset your password</a></p>` +
    `<p style="color:#666;font-size:13px">This link works once and expires in 1 hour. ` +
    `If this wasn't you, ignore this email — your password has not changed.</p>`;
  return sendMail({ to, subject: 'Reset your HireAlien password', text, html });
}

module.exports = { sendMail, sendPasswordReset, isConfigured };
