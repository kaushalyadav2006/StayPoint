const nodemailer = require("nodemailer");
const Booking = require("../models/booking.js");
const {
  computeBookingBreakdown,
  computeRefundDetails,
  formatUtcDisplayDate,
  formatBookingRef,
} = require("./bookingPricing.js");
const { generatePaymentReceiptPdf } = require("./receiptPdf.js");
const getListingMapUrl = require("./listingMapUrl.js");

let cachedTransporter = null;
const SMTP_TIMEOUTS = {
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 30_000,
};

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

  if (!smtpUser || !smtpPass) {
    throw new Error(
      "SMTP credentials are not configured. Set SMTP_USER and SMTP_PASS to enable email delivery.",
    );
  }

  if (smtpHost && smtpUser && smtpPass) {
    cachedTransporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
      ...SMTP_TIMEOUTS,
    });
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    service: process.env.EMAIL_SERVICE || "gmail",
    auth: { user: smtpUser, pass: smtpPass },
    ...SMTP_TIMEOUTS,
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

function renderEmailLayout({
  title,
  intro,
  listingName,
  propertyLocation,
  mapUrl = null,
  metaRows = [],
  summaryRows = [],
  footerNote = "",
}) {
  const metaHtml = metaRows
    .map(
      ([label, value]) =>
        `<tr><td style="padding: 4px 0; color: #717171;">${escapeHtml(label)}</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${escapeHtml(value)}</td></tr>`,
    )
    .join("");

  const summaryHtml = summaryRows
    .map((row) => {
      const borderStyle = row.isTotal
        ? "border-top: 1px solid #eeeeee; padding: 10px 0 0; font-size: 15px; font-weight: 700;"
        : "padding: 6px 0; color: #717171;";
      const valueStyle = row.isTotal
        ? `padding: 10px 0 0; text-align: right; font-size: 15px; font-weight: 700; color: ${row.color || "#FF385C"};`
        : `padding: 6px 0; text-align: right; font-weight: 600; color: ${row.color || "#222222"};`;
      return `<tr><td style="${borderStyle}">${escapeHtml(row.label)}</td><td style="${valueStyle}">${escapeHtml(row.value)}</td></tr>`;
    })
    .join("");

  return `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px;">
        <span style="color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</span>
      </div>
      <h2 style="margin: 0 0 8px; font-size: 20px; color: #222222;">${escapeHtml(title)}</h2>
      <p style="margin: 0 0 18px; color: #717171; font-size: 14px;">${escapeHtml(intro)}</p>

      <div style="padding: 16px; border: 1px solid #eeeeee; border-radius: 10px; background: #faf7f5; margin-bottom: 18px;">
        <p style="margin: 0 0 6px; font-size: 15px; font-weight: 700; color: #222222;">${escapeHtml(listingName)}</p>
        <p style="margin: 0 0 10px; font-size: 13px; color: #717171;">${escapeHtml(propertyLocation)}</p>
        ${mapUrl ? `<p style="margin: 0 0 10px; font-size: 13px;"><a href="${escapeHtml(mapUrl)}" style="color: #1769AA; font-weight: 700;">Open listing location in Google Maps</a></p>` : ""}
        <table style="width: 100%; border-collapse: collapse; font-size: 13px;">${metaHtml}</table>
      </div>

      ${summaryHtml ? `<table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 14px;">${summaryHtml}</table>` : ""}
      ${footerNote ? `<p style="margin: 14px 0 0; color: #717171; font-size: 12.5px;">${escapeHtml(footerNote)}</p>` : ""}
    </div>
  `;
}

async function deliverMail({
  customTransporter = null,
  to,
  subject,
  text,
  html,
  attachments = [],
}) {
  const transporter = customTransporter || (await getMailTransporter());
  const fromAddress =
    process.env.EMAIL_FROM ||
    process.env.SMTP_USER ||
    process.env.EMAIL_USER ||
    "StayPoint Bookings <no-reply@staypoint.local>";

  const info = await transporter.sendMail({
    from: fromAddress,
    to,
    subject,
    text,
    html,
    attachments,
  });

  return { sent: true, to, messageId: info.messageId };
}

function buildBookingConfirmationEmailContent(booking) {
  const listing = booking.listing || {};
  const mapUrl = getListingMapUrl(listing);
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
  const isConfirmed = booking.status === "confirmed";

  const subject = isConfirmed
    ? `StayPoint Booking Confirmed #${bookingRef} – ${listingName}`
    : `StayPoint Payment Receipt #${bookingRef} – ${listingName}`;

  const text = [
    `Hi ${guestName},`,
    "",
    isConfirmed
      ? "Your payment was successful and your StayPoint booking is confirmed."
      : "Your payment was successful and your StayPoint booking request has been sent.",
    "",
    `Listing: ${listingName}`,
    `Location: ${propertyLocation}`,
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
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

  const html = renderEmailLayout({
    title: isConfirmed
      ? "Booking & Payment Confirmed"
      : "Payment Received — Booking Request Sent",
    intro: isConfirmed
      ? `Hi ${guestName}, your stay is confirmed because rooms were available. Your payment receipt is attached.`
      : `Hi ${guestName}, thank you for booking with StayPoint. Your payment receipt is attached.`,
    listingName,
    propertyLocation,
    mapUrl,
    metaRows: [
      ["Booking ID", bookingIdStr],
      ["Check-in", checkInLabel],
      ["Check-out", checkOutLabel],
      ["Razorpay Payment ID", paymentId],
    ],
    summaryRows: [
      {
        label: `Stay charges (${nights} ${nights === 1 ? "night" : "nights"})`,
        value: `₹ ${subtotal.toLocaleString("en-IN")}`,
      },
      {
        label: "GST (18%)",
        value: `₹ ${gstAmount.toLocaleString("en-IN")}`,
      },
      {
        label: "Total Paid",
        value: `₹ ${totalAmount.toLocaleString("en-IN")}`,
        isTotal: true,
      },
    ],
  });

  return { subject, text, html, bookingRef };
}

function buildHostNewBookingEmailContent(booking) {
  const listing = booking.listing || {};
  const mapUrl = getListingMapUrl(listing);
  const { nights, totalAmount } = computeBookingBreakdown(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "Your StayPoint Listing";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = formatUtcDisplayDate(booking.checkIn);
  const checkOutLabel = formatUtcDisplayDate(booking.checkOut);
  const hostName = listing.owner?.username || "Host";
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const isConfirmed = booking.status === "confirmed";

  const subject = isConfirmed
    ? `New Confirmed Booking #${bookingRef} – ${listingName}`
    : `New Paid Booking Request #${bookingRef} – ${listingName}`;
  const text = [
    `Hi ${hostName},`,
    "",
    isConfirmed
      ? "A guest's payment was successful and their booking was automatically confirmed because rooms were available."
      : "You have received a new paid booking request on StayPoint.",
    "",
    `Listing: ${listingName}`,
    `Location: ${propertyLocation}`,
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
    `Booking ID: ${bookingIdStr}`,
    `Guest: ${guestName} (${booking.guestEmail || "-"}, ${booking.guestPhone || "-"})`,
    `Check-in: ${checkInLabel}`,
    `Check-out: ${checkOutLabel}`,
    `Nights: ${nights} | Guests: ${booking.guests}`,
    `Total Paid: Rs. ${totalAmount.toLocaleString("en-IN")} (Payment ID: ${booking.razorpayPaymentId || "N/A"})`,
    "",
    isConfirmed
      ? "No action is needed; this booking is already confirmed."
      : "Open your Hosting Dashboard (/host/bookings) to review this request.",
  ].join("\n");

  const html = renderEmailLayout({
    title: isConfirmed ? "New Confirmed Booking" : "New Paid Booking Request",
    intro: isConfirmed
      ? `Hi ${hostName}, ${guestName} completed Razorpay payment and their booking was automatically confirmed because rooms were available.`
      : `Hi ${hostName}, ${guestName} completed Razorpay payment and sent a booking request for your property.`,
    listingName,
    propertyLocation,
    mapUrl,
    metaRows: [
      ["Booking ID", bookingIdStr],
      ["Guest", guestName],
      ["Guest Contact", `${booking.guestEmail || "-"} · ${booking.guestPhone || "-"}`],
      ["Check-in", checkInLabel],
      ["Check-out", checkOutLabel],
      ["Duration & Guests", `${nights} ${nights === 1 ? "night" : "nights"} · ${booking.guests}`],
    ],
    summaryRows: [
      {
        label: "Total Paid (incl. 18% GST)",
        value: `₹ ${totalAmount.toLocaleString("en-IN")}`,
        isTotal: true,
        color: "#167a56",
      },
    ],
    footerNote: isConfirmed
      ? "No action is needed; this booking is already confirmed."
      : "Visit Guest bookings (/host/bookings) on StayPoint to review this request.",
  });

  return { subject, text, html, bookingRef };
}

function buildBookingStatusUpdateEmailContent(booking, eventType) {
  const listing = booking.listing || {};
  const mapUrl = getListingMapUrl(listing);
  const { nights } = computeBookingBreakdown(booking);
  const { totalPaid, cancellationFee, refundAmount } = computeRefundDetails(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "StayPoint Property";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = formatUtcDisplayDate(booking.checkIn);
  const checkOutLabel = formatUtcDisplayDate(booking.checkOut);
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const isRefunded = booking.paymentStatus === "refunded";

  let subject;
  let title;
  let intro;
  if (eventType === "confirmed") {
    subject = `Booking Confirmed #${bookingRef} – ${listingName}`;
    title = "Your Booking Is Confirmed!";
    intro = `Hi ${guestName}, great news — the host has confirmed your upcoming stay.`;
  } else if (eventType === "declined") {
    subject = `Booking Declined & Refunded #${bookingRef} – ${listingName}`;
    title = "Booking Declined — Refund Initiated";
    intro = `Hi ${guestName}, unfortunately the host could not accept your request for these dates.${isRefunded ? " A full refund has been initiated." : ""}`;
  } else if (eventType === "listing_deleted") {
    subject = `Booking Cancelled & Refunded #${bookingRef} – ${listingName}`;
    title = "Listing Removed — Full Refund Initiated";
    intro = `Hi ${guestName}, the host removed this listing, so your booking has been cancelled.${isRefunded ? " A full refund has been initiated." : ""}`;
  } else {
    subject = `Booking Cancelled #${bookingRef} – ${listingName}`;
    title = isRefunded ? "Booking Cancelled & Refund Initiated" : "Booking Cancelled";
    intro = isRefunded
      ? `Hi ${guestName}, your booking has been cancelled. After deducting the cancellation charge, your refund details are below.`
      : `Hi ${guestName}, your StayPoint booking has been cancelled.`;
  }

  const metaRows = [
    ["Booking ID", bookingIdStr],
    ["Check-in", checkInLabel],
    ["Check-out", checkOutLabel],
    ["Duration & Guests", `${nights} ${nights === 1 ? "night" : "nights"} · ${booking.guests}`],
  ];
  if (eventType === "confirmed" && (listing.hostPhone || listing.hostEmail)) {
    metaRows.push([
      "Host Contact",
      [listing.hostPhone, listing.hostEmail].filter(Boolean).join(" · "),
    ]);
  }
  if (booking.razorpayPaymentId) {
    metaRows.push(["Razorpay Payment ID", booking.razorpayPaymentId]);
  }
  if (booking.refundId) {
    metaRows.push(["Razorpay Refund ID", booking.refundId]);
  }

  const summaryRows = [];
  if (isRefunded) {
    summaryRows.push({
      label: "Total Paid",
      value: `₹ ${totalPaid.toLocaleString("en-IN")}`,
    });
    if (cancellationFee > 0) {
      summaryRows.push({
        label: "Less: Cancellation Charge",
        value: `- ₹ ${cancellationFee.toLocaleString("en-IN")}`,
        color: "#b42338",
      });
    }
    summaryRows.push({
      label: "Total Refunded",
      value: `₹ ${refundAmount.toLocaleString("en-IN")}`,
      isTotal: true,
      color: "#b42338",
    });
  } else if (booking.paymentStatus === "paid") {
    summaryRows.push({
      label: "Total Paid",
      value: `₹ ${totalPaid.toLocaleString("en-IN")}`,
      isTotal: true,
      color: "#167a56",
    });
  }

  const textLines = [
    `Hi ${guestName},`,
    "",
    intro,
    "",
    `Listing: ${listingName}`,
    `Location: ${propertyLocation}`,
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
    `Booking ID: ${bookingIdStr}`,
    `Check-in: ${checkInLabel}`,
    `Check-out: ${checkOutLabel}`,
  ];
  if (isRefunded) {
    textLines.push(
      "",
      `Refund Breakdown:`,
      `- Total Paid: Rs. ${totalPaid.toLocaleString("en-IN")}`,
      `- Cancellation Charge: Rs. ${cancellationFee.toLocaleString("en-IN")}`,
      `- Total Refunded: Rs. ${refundAmount.toLocaleString("en-IN")}`,
      `- Refund ID: ${booking.refundId || "N/A"}`,
      "",
      "Your Cancellation & Refund PDF receipt is attached.",
    );
  }

  const html = renderEmailLayout({
    title,
    intro,
    listingName,
    propertyLocation,
    mapUrl,
    metaRows,
    summaryRows,
    footerNote: isRefunded
      ? "Your Cancellation & Refund PDF receipt is attached to this email."
      : "",
  });

  return { subject, text: textLines.join("\n"), html, bookingRef, isRefunded };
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
    const { subject, text, html, bookingRef } =
      buildBookingConfirmationEmailContent(claimedBooking);
    const pdfBuffer = await generatePaymentReceiptPdf(claimedBooking);

    return await deliverMail({
      customTransporter,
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

async function sendHostNewBookingEmail(bookingIdOrDoc, { customTransporter = null } = {}) {
  const bookingId = bookingIdOrDoc?._id || bookingIdOrDoc;
  if (!bookingId) return { sent: false, reason: "missing-booking-id" };

  const claimedBooking = await Booking.findOneAndUpdate(
    {
      _id: bookingId,
      paymentStatus: "paid",
      hostNotificationSent: { $ne: true },
    },
    {
      $set: {
        hostNotificationSent: true,
        hostNotificationSentAt: new Date(),
      },
    },
    { new: true },
  )
    .populate({
      path: "listing",
      populate: { path: "owner", select: "username email" },
    })
    .populate("guest", "username email");

  if (!claimedBooking) {
    return { sent: false, alreadySentOrUnpaid: true };
  }

  const hostRecipient = String(
    claimedBooking.listing?.hostEmail ||
      claimedBooking.listing?.owner?.email ||
      "",
  ).trim();
  if (!hostRecipient) {
    await Booking.findByIdAndUpdate(bookingId, {
      $set: { hostNotificationSent: false },
      $unset: { hostNotificationSentAt: 1 },
    });
    return { sent: false, reason: "missing-host-recipient" };
  }

  try {
    const { subject, text, html } =
      buildHostNewBookingEmailContent(claimedBooking);
    return await deliverMail({
      customTransporter,
      to: hostRecipient,
      subject,
      text,
      html,
    });
  } catch (err) {
    await Booking.findByIdAndUpdate(bookingId, {
      $set: { hostNotificationSent: false },
      $unset: { hostNotificationSentAt: 1 },
    });
    console.error("Failed to send host new-booking notification:", err);
    return { sent: false, error: err.message };
  }
}

async function sendBookingStatusUpdateEmail(
  bookingIdOrDoc,
  { eventType, listingFallback = null, customTransporter = null } = {},
) {
  const bookingId = bookingIdOrDoc?._id || bookingIdOrDoc;
  let booking = null;
  if (bookingId) {
    booking = await Booking.findById(bookingId)
      .populate({
        path: "listing",
        populate: { path: "owner", select: "username email" },
      })
      .populate("guest", "username email");
  }
  if (!booking && bookingIdOrDoc && typeof bookingIdOrDoc === "object") {
    booking = bookingIdOrDoc;
  }
  if (!booking) return { sent: false, reason: "booking-not-found" };

  if (!booking.listing && listingFallback) {
    booking.listing = listingFallback;
  }

  const recipient = String(
    booking.guest?.email || booking.guestEmail || "",
  ).trim();
  if (!recipient) return { sent: false, reason: "missing-recipient" };

  try {
    const { subject, text, html, bookingRef, isRefunded } =
      buildBookingStatusUpdateEmailContent(booking, eventType);

    const attachments = [];
    if (isRefunded) {
      const pdfBuffer = await generatePaymentReceiptPdf(booking);
      attachments.push({
        filename: `StayPoint-Cancellation-Refund-${bookingRef}.pdf`,
        content: pdfBuffer,
        contentType: "application/pdf",
      });
    }

    return await deliverMail({
      customTransporter,
      to: recipient,
      subject,
      text,
      html,
      attachments,
    });
  } catch (err) {
    console.error("Failed to send booking status update email:", err);
    return { sent: false, error: err.message };
  }
}

async function sendPasswordResetEmail({
  to,
  username,
  resetUrl,
  customTransporter = null,
} = {}) {
  const recipient = String(to || "").trim();
  if (!recipient || !resetUrl) {
    return { sent: false, reason: "missing-params" };
  }

  const displayUser = username || "StayPoint member";
  const subject = "StayPoint Password Reset Request";
  const text = [
    `Hi ${displayUser},`,
    "",
    "We received a request to reset your StayPoint password.",
    `Reset your password using this link (expires in 15 minutes):`,
    resetUrl,
    "",
    "If you did not request this change, you can safely ignore this email.",
  ].join("\n");

  const html = renderEmailLayout({
    title: "Reset Your Password",
    intro: `Hi ${displayUser}, click the link below to reset your StayPoint password. This link expires in 15 minutes.`,
    listingName: "StayPoint Account Security",
    propertyLocation: "Password Reset Request",
    metaRows: [
      ["Account", `@${displayUser}`],
      ["Reset Link", resetUrl],
    ],
    footerNote: "If you did not request a password reset, please ignore this email.",
  });

  try {
    return await deliverMail({
      customTransporter,
      to: recipient,
      subject,
      text,
      html,
    });
  } catch (err) {
    console.error("Failed to send password reset email:", err);
    return { sent: false, error: err.message };
  }
}

function buildWelcomeEmailContent({ username } = {}) {
  const displayUser = String(username || "StayPoint member");
  const listingsUrl = "https://staypoint-1-5gs8.onrender.com/listings";
  const subject = "Welcome to StayPoint!";
  const text = [
    `Hi ${displayUser},`,
    "",
    "Welcome to StayPoint, and thanks for joining us.",
    "Your account is ready. Discover a place for your next trip, or share your property with curious travelers.",
    `Explore stays: ${listingsUrl}`,
    "",
    "We’re glad you’re here.",
    "The StayPoint team",
  ].join("\n");
  const html = `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px; color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</div>
      <h2 style="margin: 0 0 8px; font-size: 20px;">Welcome to StayPoint!</h2>
      <p style="margin: 0 0 14px; color: #222222; font-size: 15px;">Hi ${escapeHtml(displayUser)},</p>
      <p style="margin: 0 0 14px; color: #717171; font-size: 14px;">Thanks for joining us. Your account is ready. Discover a place for your next trip, or share your property with curious travelers.</p>
      <p style="margin: 0 0 14px; font-size: 14px;"><a href="${escapeHtml(listingsUrl)}" style="color: #FF385C; font-weight: 700;">Explore stays on StayPoint</a></p>
      <p style="margin: 0; color: #717171; font-size: 14px;">We’re glad you’re here.<br>The StayPoint team</p>
    </div>
  `;
  return { subject, text, html };
}

async function sendWelcomeEmail({
  to,
  username,
  customTransporter = null,
} = {}) {
  const recipient = String(to || "").trim();
  if (!recipient) return { sent: false, reason: "missing-recipient" };

  const { subject, text, html } = buildWelcomeEmailContent({ username });
  try {
    return await deliverMail({
      customTransporter,
      to: recipient,
      subject,
      text,
      html,
    });
  } catch (err) {
    console.error("Failed to send signup welcome email:", err);
    return { sent: false, error: err.message };
  }
}

function buildRecoveryOtpEmailContent({ username, code } = {}) {
  const displayUser = username || "StayPoint member";
  const cleanCode = String(code || "");
  const subject = "Your StayPoint account recovery code";
  const text = [
    `Hi ${displayUser},`,
    "",
    `Your StayPoint verification code is: ${cleanCode}`,
    "This code expires in 10 minutes and can only be used once.",
    "",
    "If you did not request this code, you can ignore this email.",
  ].join("\n");
  const html = `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px; color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</div>
      <h2 style="margin: 0 0 8px; font-size: 20px;">Account recovery code</h2>
      <p style="margin: 0 0 18px; color: #717171; font-size: 14px;">Hi ${escapeHtml(displayUser)}, use this code to verify your account and continue recovery.</p>
      <div style="padding: 18px; border-radius: 10px; background: #fff3f1; color: #222222; text-align: center; font-size: 30px; font-weight: 800; letter-spacing: 8px;">${escapeHtml(cleanCode)}</div>
      <p style="margin: 18px 0 0; color: #717171; font-size: 13px;">This code expires in 10 minutes and can only be used once. If you did not request it, you can ignore this email.</p>
    </div>
  `;
  return { subject, text, html };
}

async function sendRecoveryOtpEmail({
  to,
  username,
  code,
  customTransporter = null,
} = {}) {
  const recipient = String(to || "").trim();
  const cleanCode = String(code || "").trim();
  if (!recipient || !/^\d{6}$/.test(cleanCode)) {
    return { sent: false, reason: "missing-params" };
  }

  const { subject, text, html } = buildRecoveryOtpEmailContent({
    username,
    code: cleanCode,
  });
  try {
    return await deliverMail({
      customTransporter,
      to: recipient,
      subject,
      text,
      html,
    });
  } catch (err) {
    console.error("Failed to send account recovery OTP:", err);
    return { sent: false, error: err.message };
  }
}

module.exports = {
  isSmtpConfigured,
  getMailTransporter,
  buildBookingConfirmationEmailContent,
  buildHostNewBookingEmailContent,
  buildBookingStatusUpdateEmailContent,
  sendBookingConfirmationEmail,
  sendHostNewBookingEmail,
  sendBookingStatusUpdateEmail,
  sendPasswordResetEmail,
  buildWelcomeEmailContent,
  sendWelcomeEmail,
  buildRecoveryOtpEmailContent,
  sendRecoveryOtpEmail,
};
