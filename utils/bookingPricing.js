const GUEST_CANCELLATION_FEE_INR = 200;

function computeBookingBreakdown(booking) {
  const checkInDate = new Date(booking.checkIn);
  const checkOutDate = new Date(booking.checkOut);
  const nights = Math.max(
    1,
    Math.round((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24)),
  );

  const totalAmount = Math.max(0, Math.round(Number(booking.totalAmount) || 0));
  const listingNightly = Number(booking.listing?.price || 0);

  let subtotal;
  if (listingNightly > 0) {
    const expectedSubtotal = Math.round(nights * listingNightly);
    const expectedTotal = expectedSubtotal + Math.round(expectedSubtotal * 0.18);
    subtotal =
      Math.abs(expectedTotal - totalAmount) <= 1
        ? expectedSubtotal
        : Math.round(totalAmount / 1.18);
  } else {
    subtotal = Math.round(totalAmount / 1.18);
  }

  const gstAmount = Math.max(0, totalAmount - subtotal);

  return {
    nights,
    subtotal,
    gstAmount,
    totalAmount,
  };
}

function computeRefundDetails(booking) {
  const totalPaid = Math.max(0, Math.round(Number(booking?.totalAmount) || 0));
  const storedFee = Math.max(0, Math.round(Number(booking?.cancellationFee) || 0));
  const cancellationFee = Math.min(totalPaid, storedFee);
  const hasStoredRefundAmount =
    booking?.refundAmount !== undefined &&
    booking?.refundAmount !== null &&
    Number.isFinite(Number(booking.refundAmount));
  const refundAmount = hasStoredRefundAmount
    ? Math.max(0, Math.min(totalPaid, Math.round(Number(booking.refundAmount))))
    : Math.max(0, totalPaid - cancellationFee);

  return {
    totalPaid,
    cancellationFee,
    refundAmount,
  };
}

function formatUtcDisplayDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatBookingRef(bookingId) {
  return String(bookingId || "").slice(-8).toUpperCase();
}

module.exports = {
  GUEST_CANCELLATION_FEE_INR,
  computeBookingBreakdown,
  computeRefundDetails,
  formatUtcDisplayDate,
  formatBookingRef,
};
