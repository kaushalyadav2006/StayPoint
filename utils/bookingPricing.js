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
  computeBookingBreakdown,
  formatUtcDisplayDate,
  formatBookingRef,
};
