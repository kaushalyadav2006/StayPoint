const PDFDocument = require("pdfkit");
const {
  priceQuote,
  computeRefundDetails,
  formatIstDisplayDate,
  formatIstDisplayDateTime,
  formatBookingRef,
} = require("./bookingPricing.js");
const { resolveBookingCheckInAccess } = require("./checkInAccess.js");
const getListingMapUrl = require("./listingMapUrl.js");

function formatInr(amount) {
  return `Rs. ${Number(amount || 0).toLocaleString("en-IN")}`;
}

function generatePaymentReceiptPdf(booking, { includeCheckInPass = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48 });
    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const listing = booking.listing || {};
    const extensions = Array.isArray(booking.extensions) ? booking.extensions : [];
    const quote = priceQuote(booking);
    const {
      durationLabel,
      discountPercent,
      discountLabel,
      discountAmount,
    } = quote;
    const extSubtotalSum = extensions.reduce(
      (sum, ext) => sum + Math.max(0, Math.round(Number(ext?.subtotal) || 0)),
      0,
    );
    const extGstSum = extensions.reduce(
      (sum, ext) => sum + Math.max(0, Math.round(Number(ext?.gstAmount) || 0)),
      0,
    );
    const hasStoredExtensions = extensions.length > 0;
    const subtotal =
      hasStoredExtensions && Number.isFinite(Number(booking.subtotal))
        ? Math.round(Number(booking.subtotal))
        : quote.subtotal;
    const gstAmount =
      hasStoredExtensions && Number.isFinite(Number(booking.gstAmount))
        ? Math.round(Number(booking.gstAmount))
        : quote.gstAmount;
    const totalAmount =
      hasStoredExtensions && Number.isFinite(Number(booking.totalAmount))
        ? Math.round(Number(booking.totalAmount))
        : quote.totalAmount;
    const initialSubtotal = Math.max(0, subtotal - extSubtotalSum);
    const initialGstAmount = Math.max(0, gstAmount - extGstSum);
    const baseSubtotal = quote.baseSubtotal;
    const gstLabel = quote.gstLabel;
    const { cancellationFee, refundAmount } = computeRefundDetails(booking);
    const hideGuestContact = booking.hostContactAllowed === false;
    const roomsBooked = Math.max(1, Math.floor(Number(booking.roomsBooked) || 1));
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
        `Date: ${formatIstDisplayDate((isRefunded ? booking.refundedAt : booking.paidAt) || booking.updatedAt || booking.createdAt)}`,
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
      ["Check-in", booking.startAt ? formatIstDisplayDateTime(booking.startAt) : formatIstDisplayDate(booking.checkIn)],
      ["Check-out", booking.endAt ? formatIstDisplayDateTime(booking.endAt) : formatIstDisplayDate(booking.checkOut)],
      [
        "Duration & Rooms",
        `${durationLabel} · ${roomsBooked} ${roomsBooked === 1 ? "room" : "rooms"} · ${booking.guests} ${booking.guests === 1 ? "guest" : "guests"}`,
      ],
      ["Guest Name", booking.guestName || booking.guest?.username || "Guest"],
      [
        "Registered Email",
        hideGuestContact
          ? booking.hostContactHiddenReason || "Hidden by privacy settings"
          : booking.guest?.email || booking.guestEmail || "-",
      ],
      [
        "Guest Phone",
        hideGuestContact
          ? booking.hostContactHiddenReason || "Hidden by privacy settings"
          : booking.guestPhone || "-",
      ],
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
    if (hasStoredExtensions) {
      doc
        .fillColor("#555555")
        .font("Helvetica")
        .fontSize(10.5)
        .text("Initial stay charges", 48, y)
        .text(formatInr(initialSubtotal), 340, y, { align: "right", width: 207 });
      y += 18;
      doc
        .fillColor("#555555")
        .font("Helvetica")
        .fontSize(10)
        .text("Initial stay GST", 48, y)
        .text(formatInr(initialGstAmount), 340, y, { align: "right", width: 207 });
      y += 18;

      extensions.forEach((ext, idx) => {
        if (y > 670) {
          doc.addPage();
          y = 56;
        }
        const extDur = ext.durationLabel || "Stay extension";
        const extSub = Math.round(Number(ext.subtotal) || 0);
        const extGst = Math.round(Number(ext.gstAmount) || 0);
        doc
          .fillColor("#222222")
          .font("Helvetica-Bold")
          .fontSize(10)
          .text(`Extension #${idx + 1} (${extDur})`, 48, y)
          .font("Helvetica")
          .text(formatInr(extSub + extGst), 340, y, { align: "right", width: 207 });
        y += 15;
        doc
          .fillColor("#717171")
          .font("Helvetica")
          .fontSize(9)
          .text(
            `Subtotal ${formatInr(extSub)} + GST ${formatInr(extGst)}${ext.razorpayPaymentId ? ` · ${ext.razorpayPaymentId}` : ""}`,
            48,
            y,
            { width: 499 },
          );
        y += 18;
      });
    } else {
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
    }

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
    y += 30;
    const extPaymentIds = extensions
      .map((ext) => String(ext?.razorpayPaymentId || "").trim())
      .filter(Boolean);
    const refundList = Array.isArray(booking.refundIds) && booking.refundIds.length
      ? booking.refundIds
      : booking.refundId
        ? [booking.refundId]
        : [];
    const extraTxLines = (extPaymentIds.length ? 1 : 0) + (refundList.length ? 2 : 0);
    const txBoxHeight = 58 + extraTxLines * 14;
    if (y + txBoxHeight > 730) {
      doc.addPage();
      y = 56;
    }
    doc
      .roundedRect(48, y, 499, txBoxHeight, 8)
      .fillColor("#FAF7F5")
      .fill();

    doc
      .fillColor("#717171")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text("RAZORPAY TRANSACTION REFERENCE", 64, y + 12);

    let txY = y + 28;
    doc
      .fillColor("#222222")
      .font("Helvetica")
      .fontSize(9.5)
      .text(`Payment ID: ${booking.razorpayPaymentId || "N/A"}`, 64, txY);
    txY += 14;
    doc.text(`Order ID: ${booking.razorpayOrderId || "N/A"}`, 64, txY);
    txY += 14;

    if (extPaymentIds.length) {
      doc.text(`Extension Payment IDs: ${extPaymentIds.join(", ")}`, 64, txY, {
        width: 467,
      });
      txY += 14;
    }

    if (refundList.length) {
      doc.text(`Refund ID(s): ${refundList.join(", ")}`, 64, txY, { width: 467 });
      txY += 14;
      doc.text(
        `Refunded On: ${formatIstDisplayDate(booking.refundedAt || booking.updatedAt || new Date())}`,
        64,
        txY,
      );
    }

    // Check-in Guide & Access Pass (unlocked only for the booking guest inside permitted window)
    const checkInAccess = includeCheckInPass
      ? resolveBookingCheckInAccess(booking)
      : { unlocked: false, state: "restricted" };
    y += txBoxHeight + 14;
    if (checkInAccess.unlocked && y > 650) {
      doc.addPage();
      y = 56;
    }
    if (checkInAccess.unlocked && y < 650) {
      const guide = checkInAccess.guide || {};
      const guideLines = [
        guide.parkingInfo ? `Parking: ${guide.parkingInfo}` : null,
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
      y += boxHeight;
    } else if (checkInAccess.state === "locked") {
      if (y > 700) {
        doc.addPage();
        y = 56;
      }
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
      y += 40;
    }

    // Footer
    if (y > 742) {
      doc.addPage();
    }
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
