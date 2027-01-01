const crypto = require("crypto");
const Booking = require("../models/booking.js");
const {
  priceQuote,
  computeRefundDetails,
  formatIstDisplayDate,
  formatIstDisplayDateTime,
  formatBookingRef,
} = require("./bookingPricing.js");
const { generatePaymentReceiptPdf } = require("./receiptPdf.js");
const getListingMapUrl = require("./listingMapUrl.js");
const { getHostContactShareStatus } = require("./privacy.js");

const STAYPOINT_BASE_URL = "https://staypoint-1-5gs8.onrender.com";
const GMAIL_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const GUEST_GENDER_LABELS = {
  male: "Male",
  female: "Female",
  "prefer-not-to-say": "Prefer not to say",
};
let cachedGmailAccessToken = null;
let gmailAccessTokenExpiresAt = 0;
let gmailAccessTokenRequest = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getBookingGuestDetails(booking) {
  const guestNames = Array.isArray(booking.guestNames) ? booking.guestNames : [];
  const guestDetails = Array.isArray(booking.guestDetails)
    ? booking.guestDetails
    : [];
  const guestCount = Number(booking.guests);
  const count = Math.max(
    Number.isInteger(guestCount) && guestCount > 0 ? guestCount : 0,
    guestNames.length,
    guestDetails.length,
    1,
  );
  const primaryGuestName =
    booking.guestName || booking.guest?.username || "Guest";

  return Array.from({ length: count }, (_, index) => {
    const detail = guestDetails[index] || {};
    const genderValue = String(detail.gender || "");
    return {
      number: index + 1,
      name:
        detail.name ||
        guestNames[index] ||
        (index === 0 ? primaryGuestName : `Guest ${index + 1}`),
      age: detail.age ?? "Not provided",
      gender: GUEST_GENDER_LABELS[genderValue] || genderValue || "Not provided",
    };
  });
}

function formatGuestDetailsForEmail(guest) {
  return `Name: ${guest.name} · Age: ${guest.age} · Gender: ${guest.gender}`;
}

function renderEmailLayout({
  title,
  intro,
  listingName,
  propertyLocation,
  mapUrl = null,
  metaRows = [],
  guestRows = [],
  summaryRows = [],
  footerNote = "",
  preheader = "A new update from StayPoint.",
  statusLabel = "STAYPOINT UPDATE",
  statusColor = "#ff385c",
  ctaLabel = null,
  ctaUrl = null,
}) {
  const metaHtml = metaRows
    .map(([label, value], index) => {
      const rowBackground = index % 2 === 0 ? "#ffffff" : "#fafafa";
      return `<tr><td style="padding:10px 12px; color:#71717a; background-color:${rowBackground}; border-bottom:1px solid #eeeeef; font-size:13px;">${escapeHtml(label)}</td><td align="right" style="padding:10px 12px; color:#303039; background-color:${rowBackground}; border-bottom:1px solid #eeeeef; font-size:13px; font-weight:700;">${escapeHtml(value)}</td></tr>`;
    })
    .join("");

  const guestDetailsHtml = guestRows
    .map((guest) => {
      const guestFields = [
        ["Name", guest.name],
        ["Age", guest.age],
        ["Gender", guest.gender],
      ]
        .map(
          ([label, value], index) =>
            `<tr><td style="padding:7px 10px;${index < 2 ? " border-bottom:1px solid #f0e7e1;" : ""} color:#71717a; font-size:12px;">${label}</td><td align="right" style="padding:7px 10px;${index < 2 ? " border-bottom:1px solid #f0e7e1;" : ""} color:#303039; font-size:12px; font-weight:700;">${escapeHtml(value)}</td></tr>`,
        )
        .join("");
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:9px; border:1px solid #eee2d8; border-radius:10px; background-color:#fffaf7; overflow:hidden;"><tr><td colspan="2" style="padding:10px 10px 5px; color:#635753; font-size:13px; font-weight:700;">Guest ${escapeHtml(guest.number)}</td></tr>${guestFields}</table>`;
    })
    .join("");

  const summaryHtml = summaryRows
    .map((row) => {
      const isTotal = Boolean(row.isTotal);
      const rowColor = /^#[\da-f]{6}$/i.test(row.color || "")
        ? row.color
        : isTotal
          ? "#ff385c"
          : "#303039";
      const cellStyle = isTotal
        ? `padding:13px 12px; border-top:2px solid #e8e8ec; background-color:#fff8f8; font-size:15px; font-weight:700; color:${rowColor};`
        : "padding:9px 12px; border-bottom:1px solid #eeeeef; background-color:#ffffff; color:#71717a; font-size:13px;";
      const valueStyle = isTotal
        ? `padding:13px 12px; border-top:2px solid #e8e8ec; background-color:#fff8f8; text-align:right; font-size:16px; font-weight:800; color:${rowColor};`
        : `padding:9px 12px; border-bottom:1px solid #eeeeef; background-color:#ffffff; text-align:right; font-size:13px; font-weight:700; color:${rowColor};`;
      return `<tr><td style="${cellStyle}">${escapeHtml(row.label)}</td><td align="right" style="${valueStyle}">${escapeHtml(row.value)}</td></tr>`;
    })
    .join("");

  const safeStatusColor = /^#[\da-f]{6}$/i.test(statusColor)
    ? statusColor
    : "#ff385c";
  const mapLink = mapUrl
    ? `<a href="${escapeHtml(mapUrl)}" style="color:#1769aa; font-size:12px; line-height:18px; font-weight:700; text-decoration:underline;">View location on Google Maps</a>`
    : "";
  const actionButton =
    ctaLabel && ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;"><tr><td align="center" bgcolor="${safeStatusColor}" style="border-radius:8px; background-color:${safeStatusColor};"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block; padding:13px 22px; border:1px solid ${safeStatusColor}; border-radius:8px; color:#ffffff; font-size:14px; line-height:20px; font-weight:700; text-decoration:none;">${escapeHtml(ctaLabel)}</a></td></tr></table>`
      : "";

  return `
    <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${escapeHtml(preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; margin:0; padding:0; background-color:#f5f6fa; font-family:Arial, Helvetica, sans-serif; color:#222222;">
      <tr>
        <td align="center" style="padding:30px 14px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; overflow:hidden; border:1px solid #ececf0; border-radius:15px; background-color:#ffffff;">
            <tr>
              <td style="padding:21px 30px; background-color:#fff3f5; border-bottom:1px solid #ffe2e7;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="color:#ff385c; font-size:21px; line-height:27px; font-weight:800; letter-spacing:-0.4px;">StayPoint</td>
                    <td align="right"><span style="display:inline-block; padding:5px 9px; border-radius:20px; background-color:${safeStatusColor}; color:#ffffff; font-size:10px; line-height:14px; font-weight:700; letter-spacing:0.6px;">${escapeHtml(statusLabel)}</span></td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:30px;">
                <h1 style="margin:0 0 10px; color:#24242b; font-size:25px; line-height:32px; font-weight:750;">${escapeHtml(title)}</h1>
                <p style="margin:0 0 22px; color:#64646d; font-size:14px; line-height:22px;">${escapeHtml(intro)}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px; border:1px solid #eeeeef; border-radius:10px; background-color:#fafafa;">
                  <tr><td style="padding:15px 15px 5px; color:#24242b; font-size:16px; line-height:22px; font-weight:700;">${escapeHtml(listingName)}</td></tr>
                  <tr><td style="padding:0 15px 12px; color:#777780; font-size:13px; line-height:19px;">${escapeHtml(propertyLocation)}${mapLink ? `<br>${mapLink}` : ""}</td></tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse; border:1px solid #eeeeef; border-radius:9px; overflow:hidden;">
                  ${metaHtml}
                </table>
                ${guestDetailsHtml ? `<div style="margin-top:18px;"><div style="color:#635753; font-size:14px; line-height:19px; font-weight:700;">Guest details</div>${guestDetailsHtml}</div>` : ""}
                ${summaryHtml ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px; border-collapse:collapse;">${summaryHtml}</table>` : ""}
                ${actionButton}
                ${footerNote ? `<p style="margin:20px 0 0; padding:13px 15px; border-left:3px solid ${safeStatusColor}; background-color:#fafafa; color:#66666f; font-size:12px; line-height:19px;">${escapeHtml(footerNote)}</p>` : ""}
              </td>
            </tr>
            <tr>
              <td style="padding:17px 30px; border-top:1px solid #eeeeef; background-color:#fafafa; color:#85858c; font-size:11px; line-height:17px;">
                This is an automated StayPoint booking update.<br>
                <span style="color:#ff385c; font-weight:700;">StayPoint</span> · Your stay, your way
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  `;
}

function getGmailOAuthCredentials() {
  const clientId = String(process.env.GMAIL_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GMAIL_CLIENT_SECRET || "").trim();
  const refreshToken = String(process.env.GMAIL_REFRESH_TOKEN || "").trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN must be configured.",
    );
  }
  return { clientId, clientSecret, refreshToken };
}

async function requestGmailAccessToken(credentials) {
  const response = await fetch(GMAIL_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const responseBody = await response.json();
  if (!response.ok) {
    const errorMessage =
      responseBody?.error_description ||
      responseBody?.error ||
      "Unknown Google OAuth error";
    throw new Error(
      `Google OAuth token request failed (${response.status}): ${errorMessage}`,
    );
  }
  if (!responseBody?.access_token) {
    throw new Error("Google OAuth response did not include an access token.");
  }

  gmailAccessTokenExpiresAt =
    Date.now() + Math.max(0, Number(responseBody.expires_in || 3600) - 60) * 1000;
  cachedGmailAccessToken = responseBody.access_token;
  return cachedGmailAccessToken;
}

async function getGmailAccessToken(credentials) {
  if (
    cachedGmailAccessToken &&
    Date.now() < gmailAccessTokenExpiresAt
  ) {
    return cachedGmailAccessToken;
  }

  if (!gmailAccessTokenRequest) {
    gmailAccessTokenRequest = requestGmailAccessToken(credentials);
  }
  try {
    return await gmailAccessTokenRequest;
  } finally {
    gmailAccessTokenRequest = null;
  }
}

function encodeMimeHeader(value) {
  const cleanValue = String(value || "").replace(/[\r\n]+/g, " ").trim();
  return `=?UTF-8?B?${Buffer.from(cleanValue, "utf8").toString("base64")}?=`;
}

function encodeMimeBody(value) {
  const content = Buffer.isBuffer(value)
    ? value
    : Buffer.from(String(value || ""), "utf8");
  const base64 = content.toString("base64");
  return base64.match(/.{1,76}/g)?.join("\r\n") || "";
}

function buildMimeMessage({ from, to, subject, text, html, attachments = [] }) {
  const cleanFrom = String(from || "").replace(/[\r\n]+/g, " ").trim();
  const cleanTo = String(to || "").replace(/[\r\n]+/g, " ").trim();
  if (!cleanFrom || !cleanTo) {
    throw new Error("EMAIL_FROM and the recipient email address are required.");
  }

  const alternativeBoundary = `staypoint_alt_${crypto.randomBytes(12).toString("hex")}`;
  const mixedBoundary = `staypoint_mixed_${crypto.randomBytes(12).toString("hex")}`;
  const alternativeBody = [
    `--${alternativeBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeMimeBody(text),
    `--${alternativeBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeMimeBody(html),
    `--${alternativeBoundary}--`,
  ].join("\r\n");

  const headers = [
    `From: ${cleanFrom}`,
    `To: ${cleanTo}`,
    `Subject: ${encodeMimeHeader(subject)}`,
    "MIME-Version: 1.0",
  ];
  let body = alternativeBody;

  if (attachments.length) {
    headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    const attachmentParts = attachments.map((attachment) => {
      const filename = String(attachment.filename || "attachment")
        .replace(/[\r\n"\\]/g, "_")
        .trim();
      const contentType = /^[\w.+-]+\/[\w.+-]+$/.test(
        String(attachment.contentType || ""),
      )
        ? attachment.contentType
        : "application/octet-stream";
      return [
        `--${mixedBoundary}`,
        `Content-Type: ${contentType}; name="${filename}"`,
        `Content-Disposition: attachment; filename="${filename}"`,
        "Content-Transfer-Encoding: base64",
        "",
        encodeMimeBody(Buffer.from(attachment.content || "")),
      ].join("\r\n");
    });
    body = [
      `--${mixedBoundary}`,
      `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
      "",
      alternativeBody,
      ...attachmentParts,
      `--${mixedBoundary}--`,
    ].join("\r\n");
  } else {
    headers.push(
      `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
    );
  }

  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}`, "utf8").toString(
    "base64url",
  );
}

async function deliverMail({ to, subject, text, html, attachments = [] }) {
  const credentials = getGmailOAuthCredentials();
  const fromAddress = String(process.env.EMAIL_FROM || "").trim();
  if (!fromAddress) {
    throw new Error("EMAIL_FROM must be set to the authorized Gmail sender.");
  }

  const accessToken = await getGmailAccessToken(credentials);
  const response = await fetch(GMAIL_SEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      raw: buildMimeMessage({
        from: fromAddress,
        to,
        subject,
        text,
        html,
        attachments,
      }),
    }),
  });
  const responseBody = await response.json();
  if (!response.ok) {
    const errorMessage =
      responseBody?.error?.message ||
      responseBody?.error_description ||
      "Unknown Gmail API error";
    throw new Error(
      `Gmail API send request failed (${response.status}): ${errorMessage}`,
    );
  }
  if (!responseBody?.id) {
    throw new Error("Gmail API response did not include a message ID.");
  }
  return { sent: true, to, messageId: responseBody.id };
}

function buildBookingConfirmationEmailContent(booking) {
  const listing = booking.listing || {};
  const mapUrl = getListingMapUrl(listing);
  const {
    durationLabel,
    baseSubtotal,
    discountPercent,
    discountLabel,
    discountAmount,
    subtotal,
    gstAmount,
    gstLabel,
    totalAmount,
    startAt,
    endAt,
    isCustomDuration,
  } = priceQuote(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "StayPoint Property";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = isCustomDuration
    ? formatIstDisplayDateTime(startAt || booking.checkIn)
    : formatIstDisplayDate(booking.checkIn);
  const checkOutLabel = isCustomDuration
    ? formatIstDisplayDateTime(endAt || booking.checkOut)
    : formatIstDisplayDate(booking.checkOut);
  const paymentId = booking.razorpayPaymentId || "N/A";
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const isThirdParty = Boolean(booking.bookingForSomeoneElse);
  const bookerName = booking.guest?.username || guestName;
  const recipientDisplayName = isThirdParty ? bookerName : guestName;
  const guestDetails = getBookingGuestDetails(booking);
  const isConfirmed = booking.status === "confirmed";

  const subject = isConfirmed
    ? `StayPoint Booking Confirmed #${bookingRef} – ${listingName}`
    : `StayPoint Payment Receipt #${bookingRef} – ${listingName}`;

  const text = [
    `Hi ${recipientDisplayName},`,
    "",
    isConfirmed
      ? "Your payment was successful and your StayPoint booking is confirmed."
      : "Your payment was successful and your StayPoint booking request has been sent.",
    ...(isThirdParty
      ? [
          `Booked for (Staying guest): ${guestName}`,
          "Note: The staying guest must present an original Government ID at check-in.",
        ]
      : []),
    "",
    `Listing: ${listingName}`,
    `Location: ${propertyLocation}`,
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
    `Booking ID: ${bookingIdStr}`,
    `Check-in: ${checkInLabel}`,
    `Check-out: ${checkOutLabel}`,
    `Duration: ${durationLabel}`,
    `Guests: ${booking.guests}`,
    "Guest details:",
    ...guestDetails.map(
      (guest) => `Guest ${guest.number}: ${formatGuestDetailsForEmail(guest)}`,
    ),
    "",
    `Payment Breakdown:`,
    ...(discountAmount > 0
      ? [
          `- Base stay tariff: Rs. ${baseSubtotal.toLocaleString("en-IN")}`,
          `- ${discountLabel || `Discount (${discountPercent}%)`}: -Rs. ${discountAmount.toLocaleString("en-IN")}`,
        ]
      : []),
    `- Stay charges: Rs. ${subtotal.toLocaleString("en-IN")}`,
    `- ${gstLabel}: Rs. ${gstAmount.toLocaleString("en-IN")}`,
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
      ? `Hi ${recipientDisplayName}, your stay${isThirdParty ? ` for ${guestName}` : ""} is confirmed because rooms were available. Your payment receipt is attached.`
      : `Hi ${recipientDisplayName}, thank you for booking with StayPoint. Your payment receipt is attached.`,
    listingName,
    propertyLocation,
    mapUrl,
    preheader: isConfirmed
      ? `Booking confirmed at ${listingName}. Your payment receipt is attached.`
      : `Payment received for your booking request at ${listingName}.`,
    statusLabel: isConfirmed ? "CONFIRMED" : "PAYMENT RECEIVED",
    statusColor: isConfirmed ? "#167a56" : "#ff385c",
    ctaLabel: "View booking details",
    ctaUrl: `${STAYPOINT_BASE_URL}/bookings/${encodeURIComponent(bookingIdStr)}`,
    footerNote: isThirdParty
      ? "Booked for someone else. The staying guest must present an original Government ID at check-in. Your payment receipt PDF is attached."
      : "Your payment receipt PDF is attached to this email.",
    metaRows: [
      ["Booking ID", bookingIdStr],
      ...(isThirdParty ? [["Booked for", guestName]] : []),
      ["Check-in", checkInLabel],
      ["Check-out", checkOutLabel],
      ["Razorpay Payment ID", paymentId],
    ],
    guestRows: guestDetails,
    summaryRows: [
      ...(discountAmount > 0
        ? [
            {
              label: `Base stay (${durationLabel})`,
              value: `₹ ${baseSubtotal.toLocaleString("en-IN")}`,
            },
            {
              label: discountLabel || `Discount (${discountPercent}%)`,
              value: `-₹ ${discountAmount.toLocaleString("en-IN")}`,
            },
          ]
        : []),
      {
        label: `Stay charges (${durationLabel})`,
        value: `₹ ${subtotal.toLocaleString("en-IN")}`,
      },
      {
        label: gstLabel,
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
  const {
    durationLabel,
    gstSummaryLabel,
    totalAmount,
    startAt,
    endAt,
    isCustomDuration,
  } = priceQuote(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "Your StayPoint Listing";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = isCustomDuration
    ? formatIstDisplayDateTime(startAt || booking.checkIn)
    : formatIstDisplayDate(booking.checkIn);
  const checkOutLabel = isCustomDuration
    ? formatIstDisplayDateTime(endAt || booking.checkOut)
    : formatIstDisplayDate(booking.checkOut);
  const hostName = listing.owner?.username || "Host";
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const isThirdParty = Boolean(booking.bookingForSomeoneElse);
  const guestDetails = getBookingGuestDetails(booking);
  const isConfirmed = booking.status === "confirmed";
  const contactShare = getHostContactShareStatus(booking);
  const guestContactSummary = contactShare.allowed
    ? `${booking.guestEmail || "No email"} · ${booking.guestPhone || "-"}`
    : contactShare.reason;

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
    `${isThirdParty ? "Staying Guest" : "Guest"}: ${guestName} (${guestContactSummary})`,
    ...(isThirdParty ? [`Booked by: @${booking.guest?.username || "guest"} (for someone else)`] : []),
    "Guest details:",
    ...guestDetails.map(
      (guest) => `Guest ${guest.number}: ${formatGuestDetailsForEmail(guest)}`,
    ),
    `Check-in: ${checkInLabel}`,
    `Check-out: ${checkOutLabel}`,
    `Duration: ${durationLabel} | Guests: ${booking.guests}`,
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
    preheader: `${guestName} ${isConfirmed ? "has a confirmed booking" : "sent a paid booking request"} for ${listingName}.`,
    statusLabel: isConfirmed ? "CONFIRMED" : "NEW PAID REQUEST",
    statusColor: isConfirmed ? "#167a56" : "#ff385c",
    ctaLabel: "Open host bookings",
    ctaUrl: `${STAYPOINT_BASE_URL}/host/bookings`,
    metaRows: [
      ["Booking ID", bookingIdStr],
      [isThirdParty ? "Staying Guest" : "Guest", guestName],
      ...(isThirdParty ? [["Booked by", `@${booking.guest?.username || "guest"} (for someone else)`]] : []),
      ["Guest Contact", guestContactSummary],
      ["Check-in", checkInLabel],
      ["Check-out", checkOutLabel],
      ["Duration & Guests", `${durationLabel} · ${booking.guests}`],
    ],
    guestRows: guestDetails,
    summaryRows: [
      {
        label: `Total Paid (incl. ${gstSummaryLabel})`,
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
  const {
    durationLabel,
    startAt,
    endAt,
    isCustomDuration,
  } = priceQuote(booking);
  const { totalPaid, cancellationFee, refundAmount } = computeRefundDetails(booking);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "StayPoint Property";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const checkInLabel = isCustomDuration
    ? formatIstDisplayDateTime(startAt || booking.checkIn)
    : formatIstDisplayDate(booking.checkIn);
  const checkOutLabel = isCustomDuration
    ? formatIstDisplayDateTime(endAt || booking.checkOut)
    : formatIstDisplayDate(booking.checkOut);
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const guestDetails = getBookingGuestDetails(booking);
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
    ["Duration & Guests", `${durationLabel} · ${booking.guests}`],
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

  const statusLabel =
    eventType === "confirmed"
      ? "CONFIRMED"
      : eventType === "declined" || eventType === "listing_deleted" || isRefunded
        ? "REFUND UPDATE"
        : "CANCELLED";
  const statusColor =
    eventType === "confirmed"
      ? "#167a56"
      : eventType === "declined" || eventType === "listing_deleted" || isRefunded
        ? "#b42338"
        : "#71717a";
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
    `Guests: ${booking.guests}`,
    "Guest details:",
    ...guestDetails.map(
      (guest) => `Guest ${guest.number}: ${formatGuestDetailsForEmail(guest)}`,
    ),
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
    preheader: isRefunded
      ? `${title} for ${listingName}. Review your refund breakdown and attached receipt.`
      : `${title} for ${listingName}.`,
    statusLabel,
    statusColor,
    ctaLabel: "View booking details",
    ctaUrl: `${STAYPOINT_BASE_URL}/bookings/${encodeURIComponent(bookingIdStr)}`,
    metaRows,
    guestRows: guestDetails,
    summaryRows,
    footerNote: isRefunded
      ? "Your Cancellation & Refund PDF receipt is attached to this email."
      : "",
  });

  return { subject, text: textLines.join("\n"), html, bookingRef, isRefunded };
}

async function sendBookingConfirmationEmail(bookingIdOrDoc) {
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
    .populate("guest", "username email phone privacySettings isDeleted");

  if (!claimedBooking) {
    return { sent: false, alreadySentOrUnpaid: true };
  }

  const bookerRecipient =
    String(claimedBooking.guest?.email || claimedBooking.guestEmail || "").trim();
  if (!bookerRecipient) {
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

    const primaryResult = await deliverMail({
      to: bookerRecipient,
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

    const optionalGuestCopy = String(claimedBooking.guestEmail || "").trim().toLowerCase();
    if (
      claimedBooking.bookingForSomeoneElse &&
      optionalGuestCopy &&
      optionalGuestCopy !== bookerRecipient.toLowerCase()
    ) {
      await deliverMail({
        to: optionalGuestCopy,
        subject,
        text,
        html,
      }).catch((err) => {
        console.warn("Optional third-party guest email delivery failed:", err?.message || err);
      });
    }

    return primaryResult;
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

function buildBookingExtensionEmailContent(booking, extensionHold = null) {
  const listing = booking.listing || {};
  const mapUrl = getListingMapUrl(listing);
  const bookingIdStr = String(booking._id);
  const bookingRef = formatBookingRef(bookingIdStr);
  const listingName = listing.title || "StayPoint Property";
  const propertyLocation =
    [listing.location, listing.country].filter(Boolean).join(", ") || "StayPoint";
  const guestName = booking.guestName || booking.guest?.username || "Guest";
  const recipientDisplayName =
    booking.bookingForSomeoneElse && booking.guest?.username
      ? `@${booking.guest.username}`
      : guestName;

  const latestExt =
    extensionHold ||
    (Array.isArray(booking.extensions) && booking.extensions.length
      ? booking.extensions[booking.extensions.length - 1]
      : null);
  const oldEndLabel = formatIstDisplayDateTime(
    latestExt?.oldEndAt || booking.endAt || booking.checkOut,
  );
  const newEndLabel = formatIstDisplayDateTime(
    latestExt?.newEndAt || booking.endAt || booking.checkOut,
  );
  const extDurationLabel = latestExt?.durationLabel || "Stay extension";
  const extSubtotal = Math.round(Number(latestExt?.subtotal) || 0);
  const extGstAmount = Math.round(Number(latestExt?.gstAmount) || 0);
  const extTotal = Math.round(
    Number(latestExt?.amount) || extSubtotal + extGstAmount,
  );
  const totalAmount = Math.round(Number(booking.totalAmount) || extTotal);
  const paymentId =
    latestExt?.razorpayPaymentId || booking.razorpayPaymentId || "Verified";

  const subject = `Stay Extension Confirmed #${bookingRef} – ${listingName}`;
  const text = [
    `Hi ${recipientDisplayName},`,
    "",
    `Your stay extension for ${listingName} is confirmed.`,
    `Booking ID: ${bookingIdStr}`,
    `Previous Check-out: ${oldEndLabel}`,
    `Updated Check-out: ${newEndLabel}`,
    `Extension Duration: +${extDurationLabel}`,
    `Extension Subtotal: Rs. ${extSubtotal.toLocaleString("en-IN")}`,
    `Extension GST: Rs. ${extGstAmount.toLocaleString("en-IN")}`,
    `Extension Paid: Rs. ${extTotal.toLocaleString("en-IN")} (Payment ID: ${paymentId})`,
    `Updated Booking Total: Rs. ${totalAmount.toLocaleString("en-IN")}`,
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
    "",
    "Your updated StayPoint payment receipt PDF is attached to this email.",
  ].join("\n");

  const html = renderEmailLayout({
    title: "Stay Extension Confirmed",
    intro: `Hi ${recipientDisplayName}, your stay at ${listingName} has been extended. Your updated check-out time and receipt PDF are attached.`,
    listingName,
    propertyLocation,
    mapUrl,
    preheader: `Stay extended (+${extDurationLabel}) at ${listingName}. Updated check-out: ${newEndLabel}.`,
    statusLabel: "EXTENDED & PAID",
    statusColor: "#167a56",
    ctaLabel: "View updated booking",
    ctaUrl: `${STAYPOINT_BASE_URL}/bookings/${encodeURIComponent(bookingIdStr)}`,
    footerNote: "Your updated StayPoint PDF receipt is attached to this email.",
    metaRows: [
      ["Booking ID", bookingIdStr],
      ["Previous Check-out", oldEndLabel],
      ["Updated Check-out", newEndLabel],
      ["Extension", `+${extDurationLabel}`],
      ["Extension Payment ID", paymentId],
    ],
    guestRows: getBookingGuestDetails(booking),
    summaryRows: [
      {
        label: `Extension charges (+${extDurationLabel})`,
        value: `₹ ${extSubtotal.toLocaleString("en-IN")}`,
      },
      {
        label: "Extension GST",
        value: `₹ ${extGstAmount.toLocaleString("en-IN")}`,
      },
      {
        label: "Extension Paid",
        value: `₹ ${extTotal.toLocaleString("en-IN")}`,
      },
      {
        label: "Updated Booking Total",
        value: `₹ ${totalAmount.toLocaleString("en-IN")}`,
        isTotal: true,
      },
    ],
  });

  return { subject, text, html, bookingRef };
}

async function sendBookingExtensionEmail(bookingIdOrDoc, extensionHold = null) {
  const bookingId = bookingIdOrDoc?._id || bookingIdOrDoc;
  if (!bookingId) return { sent: false, reason: "missing-booking-id" };

  const booking = await Booking.findById(bookingId)
    .populate("listing")
    .populate("guest", "username email phone privacySettings isDeleted");
  if (!booking || booking.paymentStatus !== "paid") {
    return { sent: false, reason: "booking-not-eligible" };
  }

  const recipient = String(
    booking.guest?.email || booking.guestEmail || "",
  ).trim();
  if (!recipient) {
    return { sent: false, reason: "missing-recipient" };
  }

  try {
    const { subject, text, html, bookingRef } =
      buildBookingExtensionEmailContent(booking, extensionHold);
    const pdfBuffer = await generatePaymentReceiptPdf(booking);

    const primaryResult = await deliverMail({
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

    const optionalGuestCopy = String(booking.guestEmail || "").trim().toLowerCase();
    if (
      booking.bookingForSomeoneElse &&
      optionalGuestCopy &&
      optionalGuestCopy !== recipient.toLowerCase()
    ) {
      await deliverMail({
        to: optionalGuestCopy,
        subject,
        text,
        html,
      }).catch((err) => {
        console.warn("Optional third-party extension copy delivery failed:", err?.message || err);
      });
    }

    return primaryResult;
  } catch (err) {
    console.error("Failed to send extension confirmation email:", err);
    return { sent: false, error: err.message };
  }
}

async function sendHostNewBookingEmail(bookingIdOrDoc) {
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
    .populate("guest", "username email phone privacySettings isDeleted");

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
  { eventType, listingFallback = null } = {},
) {
  const bookingId = bookingIdOrDoc?._id || bookingIdOrDoc;
  let booking = null;
  if (bookingId) {
    booking = await Booking.findById(bookingId)
      .populate({
        path: "listing",
        populate: { path: "owner", select: "username email" },
      })
      .populate("guest", "username email phone privacySettings isDeleted");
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
  const listingsUrl = `${STAYPOINT_BASE_URL}/listings`;
  const subject = "Welcome to StayPoint!";
  const text = [
    `Welcome, ${displayUser}!`,
    "",
    "Welcome to StayPoint. Your account is ready, and your next trip is one step closer.",
    "Browse unique places to stay or share your property with curious travelers.",
    `Start exploring: ${listingsUrl}`,
    "",
    "We’re glad you’re here!",
    "The StayPoint team",
  ].join("\n");
  const html = `
    <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">Your StayPoint account is ready. Find a place for your next trip.</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0; padding:0; width:100%; background-color:#f5f6fa; font-family:Arial, Helvetica, sans-serif; color:#222222;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; border:1px solid #ececf0; border-radius:16px; overflow:hidden; background-color:#ffffff;">
            <tr>
              <td style="padding:22px 32px; background-color:#fff3f5; border-bottom:1px solid #ffe2e7;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="font-size:22px; line-height:28px; font-weight:800; letter-spacing:-0.5px; color:#ff385c;">StayPoint</td>
                    <td align="right" style="font-size:11px; line-height:16px; font-weight:700; letter-spacing:1.2px; color:#8f5260;">WELCOME ABOARD</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:38px 32px 34px;">
                <p style="margin:0 0 12px; color:#ff385c; font-size:12px; line-height:18px; font-weight:700; letter-spacing:1.4px;">YOUR NEXT JOURNEY STARTS HERE</p>
                <h1 style="margin:0 0 16px; color:#222222; font-size:30px; line-height:38px; font-weight:750;">Welcome, ${escapeHtml(displayUser)}!</h1>
                <p style="margin:0 0 12px; color:#45454d; font-size:16px; line-height:25px;">Your StayPoint account is ready. Discover a place for your next trip, or share your property with curious travelers.</p>
                <p style="margin:0 0 26px; color:#71717a; font-size:14px; line-height:22px;">We’re glad you’re here. Let’s make your next stay memorable.</p>
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;">
                  <tr>
                    <td align="center" bgcolor="#ff385c" style="border-radius:8px; background-color:#ff385c;">
                      <a href="${escapeHtml(listingsUrl)}" style="display:inline-block; padding:14px 24px; border:1px solid #ff385c; border-radius:8px; color:#ffffff; font-size:15px; line-height:20px; font-weight:700; text-decoration:none;">Explore stays</a>
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #eeeeef;">
                  <tr>
                    <td style="padding-top:18px; color:#71717a; font-size:13px; line-height:21px;">
                      <strong style="color:#34343b;">A place for every kind of trip.</strong><br>
                      Browse stays, plan your dates, and keep your booking details together in your account.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px; background-color:#fafafa; border-top:1px solid #eeeeef; color:#85858c; font-size:12px; line-height:19px;">
                You’re receiving this email because you created a StayPoint account.<br>
                <span style="color:#ff385c; font-weight:700;">StayPoint</span> · Your stay, your way
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  `;
  return { subject, text, html };
}

async function sendWelcomeEmail({
  to,
  username,
} = {}) {
  const recipient = String(to || "").trim();
  if (!recipient) return { sent: false, reason: "missing-recipient" };

  const { subject, text, html } = buildWelcomeEmailContent({ username });
  try {
    return await deliverMail({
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

function buildAccountDeletedEmailContent({
  username,
  deletedReviewsCount = 0,
  deletedListingsCount = 0,
  archivedListingsCount = 0,
} = {}) {
  const displayUser = username || "StayPoint member";
  const subject = "Your StayPoint account has been deleted";
  const details = [
    "Your personal details (username, email, phone number, bio, and profile photo) have been removed or anonymized.",
    `Authored reviews permanently deleted: ${Number(deletedReviewsCount) || 0}.`,
  ];
  if (deletedListingsCount > 0 || archivedListingsCount > 0) {
    details.push(
      `Host properties cleaned up: ${Number(deletedListingsCount) || 0} deleted, ${Number(archivedListingsCount) || 0} archived (stay history preserved safely for past guests).`,
    );
  }
  const text = [
    `Hi ${displayUser},`,
    "",
    "This email confirms that your StayPoint account has been permanently deleted.",
    ...details,
    "",
    "If you ever decide to return, you can create a fresh account using your email address anytime.",
  ].join("\n");
  const html = `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px; color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</div>
      <h2 style="margin: 0 0 8px; font-size: 20px;">Account deletion confirmed</h2>
      <p style="margin: 0 0 14px; color: #555555; font-size: 14px;">Hi ${escapeHtml(displayUser)}, your StayPoint account has been permanently deleted.</p>
      <ul style="margin: 0 0 16px; padding-left: 18px; color: #444444; font-size: 13px; line-height: 1.6;">
        ${details.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
      </ul>
      <p style="margin: 0; color: #717171; font-size: 13px;">Thank you for using StayPoint. Past booking invoices remain anonymized for legal &amp; tax compliance.</p>
    </div>
  `;
  return { subject, text, html };
}

async function sendAccountDeletedEmail({
  to,
  username,
  deletedReviewsCount = 0,
  deletedListingsCount = 0,
  archivedListingsCount = 0,
} = {}) {
  const recipient = String(to || "").trim();
  if (!recipient) return { sent: false, reason: "missing-recipient" };
  const { subject, text, html } = buildAccountDeletedEmailContent({
    username,
    deletedReviewsCount,
    deletedListingsCount,
    archivedListingsCount,
  });
  try {
    return await deliverMail({ to: recipient, subject, text, html });
  } catch (err) {
    console.error("Failed to send account deletion confirmation email:", err);
    return { sent: false, error: err.message };
  }
}

function buildEmailChangeOtpContent({ username, newEmail, code } = {}) {
  const displayUser = username || "StayPoint member";
  const cleanCode = String(code || "");
  const cleanEmail = String(newEmail || "");
  const subject = "Verify your new StayPoint email address";
  const text = [
    `Hi ${displayUser},`,
    "",
    `Use this code to verify ${cleanEmail} as your new StayPoint email address: ${cleanCode}`,
    "This code expires in 10 minutes and can only be used once.",
    "",
    "If you did not request this email change, your current email remains unchanged.",
  ].join("\n");
  const html = `
    <div style="font-family: Arial, sans-serif; color: #222222; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eeeeee; border-radius: 14px; background: #ffffff;">
      <div style="margin-bottom: 18px; color: #FF385C; font-size: 20px; font-weight: 800;">StayPoint</div>
      <h2 style="margin: 0 0 8px; font-size: 20px;">Verify your new email address</h2>
      <p style="margin: 0 0 14px; color: #555555; font-size: 14px;">Hi ${escapeHtml(displayUser)}, enter this code to replace your StayPoint email with <strong>${escapeHtml(cleanEmail)}</strong>:</p>
      <div style="padding: 18px; border-radius: 10px; background: #fff3f1; color: #222222; text-align: center; font-size: 30px; font-weight: 800; letter-spacing: 8px;">${escapeHtml(cleanCode)}</div>
      <p style="margin: 18px 0 0; color: #717171; font-size: 13px;">This code expires in 10 minutes. If you did not request this change, your existing email stays untouched.</p>
    </div>
  `;
  return { subject, text, html };
}

async function sendEmailChangeOtp({ to, username, code } = {}) {
  const recipient = String(to || "").trim();
  const cleanCode = String(code || "").trim();
  if (!recipient || !/^\d{6}$/.test(cleanCode)) {
    return { sent: false, reason: "missing-params" };
  }
  const { subject, text, html } = buildEmailChangeOtpContent({
    username,
    newEmail: recipient,
    code: cleanCode,
  });
  try {
    return await deliverMail({ to: recipient, subject, text, html });
  } catch (err) {
    console.error("Failed to send email change OTP:", err);
    return { sent: false, error: err.message };
  }
}

module.exports = {
  deliverMail,
  buildBookingConfirmationEmailContent,
  buildBookingExtensionEmailContent,
  buildHostNewBookingEmailContent,
  buildBookingStatusUpdateEmailContent,
  sendBookingConfirmationEmail,
  sendBookingExtensionEmail,
  sendHostNewBookingEmail,
  sendBookingStatusUpdateEmail,
  sendPasswordResetEmail,
  buildWelcomeEmailContent,
  sendWelcomeEmail,
  buildRecoveryOtpEmailContent,
  sendRecoveryOtpEmail,
  buildAccountDeletedEmailContent,
  sendAccountDeletedEmail,
  buildEmailChangeOtpContent,
  sendEmailChangeOtp,
};
