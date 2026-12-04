const checkInInput = document.getElementById("checkIn");
const checkOutInput = document.getElementById("checkOut");
const defaultCheckOutMin = checkOutInput?.min;

const estimateBox = document.getElementById("bookingEstimate");
const estimateNights = document.getElementById("bookingEstimateNights");
const estimateSubtotal = document.getElementById("bookingEstimateSubtotal");
const estimateGst = document.getElementById("bookingEstimateGst");
const estimateTotal = document.getElementById("bookingEstimateTotal");

function updateBookingEstimate() {
  if (!estimateBox || !checkInInput || !checkOutInput) return;
  const start = new Date(checkInInput.value);
  const end = new Date(checkOutInput.value);
  const nightlyPrice = Number(estimateBox.dataset.nightlyPrice || 0);

  if (
    !checkInInput.value ||
    !checkOutInput.value ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end <= start
  ) {
    estimateBox.hidden = true;
    return;
  }

  const nights = Math.ceil((end - start) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const gst = Math.round(subtotal * 0.18);
  const total = subtotal + gst;

  if (estimateNights) {
    estimateNights.textContent = `${nights} ${nights === 1 ? "night" : "nights"} × ₹${nightlyPrice.toLocaleString("en-IN")}`;
  }
  if (estimateSubtotal) estimateSubtotal.textContent = `₹ ${subtotal.toLocaleString("en-IN")}`;
  if (estimateGst) estimateGst.textContent = `₹ ${gst.toLocaleString("en-IN")}`;
  if (estimateTotal) estimateTotal.textContent = `₹ ${total.toLocaleString("en-IN")}`;
  estimateBox.hidden = false;
}

if (checkInInput && checkOutInput) {
  checkInInput.addEventListener("change", () => {
    checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    if (checkOutInput.value && checkOutInput.value <= checkInInput.value) {
      checkOutInput.value = "";
    }
    updateBookingEstimate();
  });

  checkOutInput.addEventListener("change", updateBookingEstimate);
  updateBookingEstimate();
}

const shareButton = document.querySelector(".show-share-btn");
if (shareButton) {
  shareButton.addEventListener("click", async () => {
    const shareData = {
      title: shareButton.dataset.title || document.title,
      url: window.location.href,
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(window.location.href);
      }
    } catch {
      // User dismissed share sheet or clipboard permission denied
    }
  });
}
