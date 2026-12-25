const PDFDocument = require("pdfkit");
const {
  priceQuote,
  computeRefundDetails,
  formatUtcDisplayDate,
  formatUtcDisplayDateTime,
  formatBookingRef,
} = require("./bookingPricing.js");
const { resolveBookingCheckInAccess } = require("./checkInAccess.js");
const getListingMapUrl = require("./listingMapUrl.js");

function formatInr(amount) {
  return `Rs. ${Number(amount || 0).toLocaleString("en-IN")}`;
}

function generatePaymentReceiptPdf(booking) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48 });
    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const listing = booking.listing || {};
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
    } = priceQuote(booking);
    const { cancellationFee, refundAmount } = computeRefundDetails(booking);
    const bookingRef = formatBookingRef(booking._id);
    const paymentStatusLabel = String(booking.paymentStatus || "unpaid").toUpperCase();
    const bookingStatusLabel = String(booking.status || "pending")
      .replace(/_/g, " ")
      .toUpperCase();
    const isRefunded = paymentStatusLabel === "REFUNDED";
    const locationText = [listing.location, listing.country]
      .filter(Boolean)
      .join(", ") || "StayPoint Property";
    const mapUrl = getListingMapUrl(listing);

    // Top brand header
    doc
      .fillColor("#FF385C")
      .font("Helvetica-Bold")
      .fontSize(22)
      .text("StayPoint", 48, 48);

    doc
      .fillColor("#717171")
      .font("Helvetica")
      .fontSize(10)
      .text(
        isRefunded ? "Cancellation & Refund Receipt" : "Official Payment Receipt",
        48,
        76,
      );

    doc
      .fillColor("#222222")
      .font("Helvetica-Bold")
      .fontSize(13)
      .text(
        `${isRefunded ? "Refund Receipt" : "Receipt"} #${bookingRef}`,
        340,
        50,
        { align: "right", width: 207 },
      );

    doc
      .fillColor("#717171")
      .font("Helvetica")
      .fontSize(9.5)
      .text(
        `Date: ${formatUtcDisplayDate((isRefunded ? booking.refundedAt : booking.paidAt) || booking.updatedAt || booking.createdAt)}`,
        340,
        69,
        { align: "right", width: 207 },
      );

    // Divider line
    doc
      .moveTo(48, 102)
      .lineTo(547, 102)
      .strokeColor("#EEEEEE")
      .lineWidth(1)
      .stroke();

    // Status pill box
    const badgeColor =
      paymentStatusLabel === "PAID"
        ? "#18825C"
        : paymentStatusLabel === "REFUNDED"
          ? "#B42338"
          : "#B47718";

    doc
      .roundedRect(48, 118, 499, 54, 8)
      .fillColor("#FAF7F5")
      .fill();

    doc
      .fillColor("#717171")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text("PAYMENT STATUS", 64, 130);

    doc
      .fillColor(badgeColor)
      .font("Helvetica-Bold")
      .fontSize(13)
      .text(
        isRefunded ? `${paymentStatusLabel} (${bookingStatusLabel})` : paymentStatusLabel,
        64,
        145,
      );

    doc
      .fillColor("#717171")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text("BOOKING ID", 280, 130, { align: "right", width: 251 });

    doc
      .fillColor("#222222")
      .font("Helvetica")
      .fontSize(10.5)
      .text(String(booking._id), 280, 146, { align: "right", width: 251 });

    // Property & Stay Details
    let y = 194;
    doc
      .fillColor("#222222")
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("Stay & Guest Details", 48, y);

    y += 22;
    const rows = [
      ["Property", listing.title || "StayPoint Property"],
      ["Location", locationText],
      ["Check-in", booking.startAt ? formatUtcDisplayDateTime(booking.startAt) : formatUtcDisplayDate(booking.checkIn)],
      ["Check-out", booking.endAt ? formatUtcDisplayDateTime(booking.endAt) : formatUtcDisplayDate(booking.checkOut)],
      ["Duration & Guests", `${durationLabel} · ${booking.guests} ${booking.guests === 1 ? "guest" : "guests"}`],
      ["Guest Name", booking.guestName || booking.guest?.username || "Guest"],
      ["Registered Email", booking.guest?.email || booking.guestEmail || "-"],
      ["Guest Phone", booking.guestPhone || "-"],
    ];

    for (const [label, value] of rows) {
      doc
        .fillColor("#717171")
        .font("Helvetica")
        .fontSize(10)
        .text(label, 48, y, { width: 150 });
      doc
        .fillColor("#222222")
        .font("Helvetica-Bold")
        .fontSize(10)
        .text(String(value), 205, y, { width: 342 });
      y += 20;
    }

    if (mapUrl) {
      doc
        .fillColor("#717171")
        .font("Helvetica")
        .fontSize(10)
        .text("Map location", 48, y, { width: 150 });
      doc
        .fillColor("#1769AA")
        .font("Helvetica-Bold")
        .fontSize(10)
        .text("Open listing location in Google Maps", 205, y, {
          width: 342,
          link: mapUrl,
          underline: true,
        });
      y += 20;
    }

    // Price Breakdown Section
    y += 14;
    doc
      .moveTo(48, y)
      .lineTo(547, y)
      .strokeColor("#EEEEEE")
      .lineWidth(1)
      .stroke();

    y += 16;
    doc
      .fillColor("#222222")
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("Payment & Tax Breakdown (INR)", 48, y);

    y += 24;
    if (discountAmount > 0) {
      doc
        .fillColor("#555555")
        .font("Helvetica")
        .fontSize(10.5)
        .text(`Base stay (${durationLabel})`, 48, y)
        .text(formatInr(baseSubtotal), 340, y, { align: "right", width: 207 });
      y += 20;
      doc
        .fillColor("#167a56")
        .font("Helvetica")
        .fontSize(10.5)
        .text(discountLabel || `Discount (${discountPercent}%)`, 48, y)
        .text(`-${formatInr(discountAmount)}`, 340, y, { align: "right", width: 207 });
      y += 20;
    }

    doc
      .fillColor("#555555")
      .font("Helvetica")
      .fontSize(10.5)
      .text(`Stay charges (${durationLabel})`, 48, y)
      .text(formatInr(subtotal), 340, y, { align: "right", width: 207 });

    y += 20;
    doc
      .fillColor("#555555")
      .font("Helvetica")
      .fontSize(10.5)
      .text(gstLabel || "GST", 48, y)
      .text(formatInr(gstAmount), 340, y, { align: "right", width: 207 });

    if (isRefunded) {
      y += 20;
      doc
        .fillColor("#555555")
        .font("Helvetica")
        .fontSize(10.5)
        .text("Total Paid", 48, y)
        .text(formatInr(totalAmount), 340, y, { align: "right", width: 207 });

      if (cancellationFee > 0) {
        y += 20;
        doc
          .fillColor("#B42338")
          .font("Helvetica")
          .fontSize(10.5)
          .text("Less: Cancellation Charge", 48, y)
          .text(`- ${formatInr(cancellationFee)}`, 340, y, {
            align: "right",
            width: 207,
          });
      }
    }

    y += 22;
    doc
      .moveTo(48, y)
      .lineTo(547, y)
      .strokeColor("#E4DAD5")
      .lineWidth(1)
      .stroke();

    y += 12;
    doc
      .fillColor("#222222")
      .font("Helvetica-Bold")
      .fontSize(12.5)
      .text(isRefunded ? "Total Refunded" : "Total Paid", 48, y)
      .fillColor(isRefunded ? "#B42338" : "#FF385C")
      .text(formatInr(isRefunded ? refundAmount : totalAmount), 340, y, {
        align: "right",
        width: 207,
      });

    // Razorpay Transaction Metadata
    y += 36;
    doc
      .roundedRect(48, y, 499, booking.refundId ? 92 : 58, 8)
      .fillColor("#FAF7F5")
      .fill();

    doc
      .fillColor("#717171")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text("RAZORPAY TRANSACTION REFERENCE", 64, y + 12);

    doc
      .fillColor("#222222")
      .font("Helvetica")
      .fontSize(9.5)
      .text(`Payment ID: ${booking.razorpayPaymentId || "N/A"}`, 64, y + 28)
      .text(`Order ID: ${booking.razorpayOrderId || "N/A"}`, 64, y + 42);

    if (booking.refundId) {
      doc.text(`Refund ID: ${booking.refundId}`, 64, y + 56);
      doc.text(
        `Refunded On: ${formatUtcDisplayDate(booking.refundedAt || booking.updatedAt || new Date())}`,
        64,
        y + 70,
      );
    }

    // Check-in Guide & Access Pass (unlocked only inside permitted check-in window)
    const checkInAccess = resolveBookingCheckInAccess(booking);
    y += booking.refundId ? 106 : 72;
    if (checkInAccess.unlocked && y < 650) {
      const guide = checkInAccess.guide || {};
      const guideLines = [
        guide.wifiName
          ? `Wi-Fi: ${guide.wifiName}${guide.wifiPassword ? ` / Pass: ${guide.wifiPassword}` : ""}`
          : null,
        guide.parkingInfo ? `Parking: ${guide.parkingInfo}` : null,
        guide.gateCode || guide.doorCode
          ? `Entry Codes: ${[guide.gateCode ? `Gate ${guide.gateCode}` : null, guide.doorCode ? `Door ${guide.doorCode}` : null].filter(Boolean).join(" | ")}`
          : null,
        guide.arrivalInstructions ? `Arrival: ${guide.arrivalInstructions}` : null,
        guide.directions ? `Directions: ${guide.directions}` : null,
      ].filter(Boolean);

      const boxHeight = Math.max(82, 42 + Math.min(4, guideLines.length) * 13);
      doc
        .roundedRect(48, y, 499, boxHeight, 8)
        .fillColor("#F5FBF8")
        .fill();
      doc
        .fillColor("#167A56")
        .font("Helvetica-Bold")
        .fontSize(9)
        .text("AUTOMATED CHECK-IN PASS & ARRIVAL GUIDE", 64, y + 10);
      doc
        .fillColor("#222222")
        .font("Helvetica-Bold")
        .fontSize(12)
        .text(`Check-in PIN: ${checkInAccess.pin}`, 64, y + 25);

      let gy = y + 43;
      doc.font("Helvetica").fontSize(8.5).fillColor("#333333");
      guideLines.slice(0, 4).forEach((line) => {
        doc.text(line, 64, gy, { width: 385 });
        gy += 13;
      });

      const matrix = Array.isArray(checkInAccess.qrMatrix) ? checkInAccess.qrMatrix : [];
      if (matrix.length) {
        const size = matrix.length;
        const cell = 3.2;
        const qrOriginX = 547 - 16 - size * cell;
        const qrOriginY = y + 12;
        doc.rect(qrOriginX - 3, qrOriginY - 3, size * cell + 6, size * cell + 6).fillColor("#FFFFFF").fill();
        doc.fillColor("#111111");
        for (let r = 0; r < size; r += 1) {
          for (let c = 0; c < size; c += 1) {
            if (matrix[r][c]) {
              doc.rect(qrOriginX + c * cell, qrOriginY + r * cell, cell, cell).fill();
            }
          }
        }
      }
    } else if (checkInAccess.state === "locked" && y < 705) {
      doc
        .roundedRect(48, y, 499, 40, 8)
        .fillColor("#FAF7F5")
        .fill();
      doc
        .fillColor("#717171")
        .font("Helvetica-Bold")
        .fontSize(8.5)
        .text("CHECK-IN PASS STATUS", 64, y + 10);
      doc
        .fillColor("#444444")
        .font("Helvetica")
        .fontSize(8.5)
        .text(
          checkInAccess.message || "Check-in PIN and arrival details unlock 24 hours before check-in.",
          64,
          y + 23,
        );
    }

    // Footer
    doc
      .fillColor("#9A8E89")
      .font("Helvetica")
      .fontSize(8.5)
      .text(
        isRefunded
          ? "This is a computer-generated cancellation and refund receipt from StayPoint."
          : "This is a computer-generated receipt from StayPoint. Thank you for booking with us.",
        48,
        755,
        { align: "center", width: 499 },
      );

    doc.end();
  });
}

module.exports = {
  generatePaymentReceiptPdf,
};
