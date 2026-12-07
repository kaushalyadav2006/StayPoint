const nodemailer = require("nodemailer");
const Booking = require("../models/booking.js");
const {
  computeBookingBreakdown,
  formatUtcDisplayDate,
  formatBookingRef,
} = require("./bookingPricing.js");
const { generatePaymentReceiptPdf } = require("./receiptPdf.js");

let cachedTransporter = null;
let warnedFallback = false;

function getSmtpConfig() {
  const smtpHost = String(process.env.SMTP_HOST || "").trim();
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpUser = String(
    process.env.SMTP_USER || process.env.EMAIL_USER || "",
  ).trim();
  const smtpPass = String(
    process.env.SMTP_PASS || process.env.EMAIL_PASS || "",
  ).trim();
  return { smtpHost, smtpPort, smtpUser, smtpPass };
}

function isSmtpConfigured() {
  const { smtpUser, smtpPass } = getSmtpConfig();
  return Boolean(smtpUser && smtpPass);
}

async function getMailTransporter() {
  if (cachedTransporter) return cachedTransporter;

  const { smtpHost, smtpPort, smtpUser, smtpPass } = getSmtpConfig();

  if (smtpHost && smtpUser && smtpPass) {
    cachedTransporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
    });
    return cachedTransporter;
  }

  if (smtpUser && smtpPass) {
    cachedTransporter = nodemailer.createTransport({
      service: process.env.EMAIL_SERVICE || "gmail",
      auth: { user: smtpUser, pass: smtpPass },
    });
    return cachedTransporter;
  }

  if (!warnedFallback) {
    warnedFallback = true;
    console.warn(
      "[Mailer] SMTP_USER / SMTP_PASS not set in .env — using non-delivery jsonTransport fallback.",
    );
  }

  // Safe development/test fallback when SMTP credentials are not configured in .env
  cachedTransporter = nodemailer.createTransport({
    jsonTransport: true,
  });
  return cachedTransporter;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildBookingConfirmationEmailContent(booking) {
  const listing = booking.listing || {};
  const { nights, subtotal, gstAmount, totalAmount } =
    computeBookingBreakdown(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "StayPoint Property";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = formatUtcDisplayDate(booking.checkIn);
  const checkOutLabel = formatUtcDisplayDate(booking.checkOut);
  const paymentId = booking.razorpayPaymentId || "N/A";
  const guestName = booking.guestName || booking.guest?.username || "Guest";

  const subject = `StayPoint Booking Confirmation #${bookingRef} – ${listingName}`;

  const text = [
    `Hi ${guestName},`,
    "",
    `Your payment was successful and your StayPoint booking is confirmed.`,
    "",
    `Listing: ${listingName}`,
    `Location: ${propertyLocation}`,
    `Booking ID: ${bookingIdStr}`,
    `Check-in: ${checkInLabel}`,
    `Check-out: ${checkOutLabel}`,
    `Nights: ${nights}`,
    `Guests: ${booking.guests}`,
    "",
    `Payment Breakdown:`,
    `- Stay charges: Rs. ${subtotal.toLocaleString("en-IN")}`,
    `- GST (18%): Rs. ${gstAmount.toLocaleString("en-IN")}`,
    `- Total Paid: Rs. ${totalAmount.toLocaleString("en-IN")}`,
    `- Razorpay Payment ID: ${paymentId}`,
    "",
    `Your PDF payment receipt is attached to this email and also available to download from your StayPoint booking details page.`,
  ].join("\n");

  const html = `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px;">
        <span style="color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</span>
      </div>
      <h2 style="margin: 0 0 8px; font-size: 20px; color: #222222;">Booking &amp; Payment Confirmed</h2>
      <p style="margin: 0 0 18px; color: #717171; font-size: 14px;">Hi ${escapeHtml(guestName)}, thank you for booking with StayPoint. Your payment receipt is attached.</p>

      <div style="padding: 16px; border: 1px solid #eeeeee; border-radius: 10px; background: #faf7f5; margin-bottom: 18px;">
        <p style="margin: 0 0 6px; font-size: 15px; font-weight: 700; color: #222222;">${escapeHtml(listingName)}</p>
        <p style="margin: 0 0 10px; font-size: 13px; color: #717171;">${escapeHtml(propertyLocation)}</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
          <tr><td style="padding: 4px 0; color: #717171;">Booking ID</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${escapeHtml(bookingIdStr)}</td></tr>
          <tr><td style="padding: 4px 0; color: #717171;">Check-in</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${escapeHtml(checkInLabel)}</td></tr>
          <tr><td style="padding: 4px 0; color: #717171;">Check-out</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${escapeHtml(checkOutLabel)}</td></tr>
          <tr><td style="padding: 4px 0; color: #717171;">Razorpay Payment ID</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${escapeHtml(paymentId)}</td></tr>
        </table>
      </div>

      <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 14px;">
        <tr><td style="padding: 6px 0; color: #717171;">Stay charges (${nights} ${nights === 1 ? "night" : "nights"})</td><td style="padding: 6px 0; text-align: right; font-weight: 600;">&#8377; ${subtotal.toLocaleString("en-IN")}</td></tr>
        <tr><td style="padding: 6px 0; color: #717171;">GST (18%)</td><td style="padding: 6px 0; text-align: right; font-weight: 600;">&#8377; ${gstAmount.toLocaleString("en-IN")}</td></tr>
        <tr style="border-top: 1px solid #eeeeee;"><td style="padding: 10px 0 0; font-size: 15px; font-weight: 700;">Total Paid</td><td style="padding: 10px 0 0; text-align: right; font-size: 15px; font-weight: 700; color: #FF385C;">&#8377; ${totalAmount.toLocaleString("en-IN")}</td></tr>
      </table>
    </div>
  `;

  return { subject, text, html, bookingRef };
}

async function sendBookingConfirmationEmail(bookingIdOrDoc, { customTransporter = null } = {}) {
  const bookingId = bookingIdOrDoc?._id || bookingIdOrDoc;
  if (!bookingId) return { sent: false, reason: "missing-booking-id" };

  // Atomically claim confirmation email delivery to prevent duplicate emails.
  const claimedBooking = await Booking.findOneAndUpdate(
    {
      _id: bookingId,
      paymentStatus: "paid",
      confirmationEmailSent: { $ne: true },
    },
    {
      $set: {
        confirmationEmailSent: true,
        confirmationEmailSentAt: new Date(),
      },
    },
    { new: true },
  )
    .populate("listing")
    .populate("guest", "username email");

  if (!claimedBooking) {
    return { sent: false, alreadySentOrUnpaid: true };
  }

  const recipient =
    String(claimedBooking.guest?.email || claimedBooking.guestEmail || "").trim();
  if (!recipient) {
    await Booking.findByIdAndUpdate(bookingId, {
      $set: { confirmationEmailSent: false },
      $unset: { confirmationEmailSentAt: 1 },
    });
    return { sent: false, reason: "missing-recipient" };
  }

  try {
    const transporter = customTransporter || (await getMailTransporter());
    const { subject, text, html, bookingRef } =
      buildBookingConfirmationEmailContent(claimedBooking);
    const pdfBuffer = await generatePaymentReceiptPdf(claimedBooking);

    const fromAddress =
      process.env.EMAIL_FROM ||
      process.env.SMTP_USER ||
      process.env.EMAIL_USER ||
      "StayPoint Bookings <no-reply@staypoint.local>";

    const info = await transporter.sendMail({
      from: fromAddress,
      to: recipient,
      subject,
      text,
      html,
      attachments: [
        {
          filename: `StayPoint-Receipt-${bookingRef}.pdf`,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    return { sent: true, to: recipient, messageId: info.messageId };
  } catch (err) {
    // Roll back lock so a transient mail error can be retried cleanly.
    await Booking.findByIdAndUpdate(bookingId, {
      $set: { confirmationEmailSent: false },
      $unset: { confirmationEmailSentAt: 1 },
    });
    console.error("Failed to send booking confirmation email:", err);
    return { sent: false, error: err.message };
  }
}

module.exports = {
  isSmtpConfigured,
  getMailTransporter,
  buildBookingConfirmationEmailContent,
  sendBookingConfirmationEmail,
};
