(() => {
  const payBtn = document.getElementById("rzpPayBtn");
  if (!payBtn) return;

  const bookingId = payBtn.dataset.bookingId;
  const statusAlert = document.getElementById("paymentStatusAlert");
  const defaultBtnHtml = payBtn.innerHTML;

  function showPaymentAlert(message, type = "error") {
    if (!statusAlert) return;
    statusAlert.textContent = message;
    statusAlert.className = `booking-payment-alert is-${type}`;
    statusAlert.hidden = false;
  }

  function resetPayBtn() {
    payBtn.disabled = false;
    payBtn.innerHTML = defaultBtnHtml;
  }

  async function recordFailure(payload) {
    try {
      await fetch(`/bookings/${bookingId}/payment/failed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Non-blocking error telemetry
    }
  }

  payBtn.addEventListener("click", async () => {
    if (payBtn.disabled) return;
    payBtn.disabled = true;
    payBtn.textContent = "Preparing checkout...";
    if (statusAlert) statusAlert.hidden = true;

    try {
      const orderRes = await fetch(`/bookings/${bookingId}/payment/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const orderData = await orderRes.json();

      if (!orderRes.ok || !orderData.ok) {
        if (orderData.alreadyPaid) {
          window.location.reload();
          return;
        }
        showPaymentAlert(orderData.message || "Could not start payment.");
        resetPayBtn();
        return;
      }

      if (typeof window.Razorpay !== "function") {
        showPaymentAlert(
          "Razorpay Checkout failed to load. Check your network connection and try again.",
        );
        resetPayBtn();
        return;
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency || "INR",
        name: "StayPoint",
        description: orderData.listingTitle || "Stay booking payment",
        order_id: orderData.orderId,
        prefill: orderData.prefill || {},
        theme: { color: "#FF385C" },
        modal: {
          ondismiss: async () => {
            await recordFailure({
              reason: "Payment cancelled before completion.",
              code: "CHECKOUT_DISMISSED",
              orderId: orderData.orderId,
            });
            showPaymentAlert("Payment was cancelled. You can try again anytime.");
            resetPayBtn();
          },
        },
        handler: async (response) => {
          payBtn.textContent = "Verifying payment...";
          try {
            const verifyRes = await fetch(`/bookings/${bookingId}/payment/verify`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok || !verifyData.ok) {
              showPaymentAlert(
                verifyData.message || "Payment verification failed.",
              );
              resetPayBtn();
              return;
            }
            window.location.reload();
          } catch {
            showPaymentAlert(
              "Unable to verify payment right now. Refresh the page before retrying.",
            );
            resetPayBtn();
          }
        },
      });

      rzp.on("payment.failed", async (failResponse) => {
        const err = failResponse?.error || {};
        await recordFailure({
          reason: err.description || "Payment failed.",
          code: err.code || "PAYMENT_FAILED",
          orderId: err.metadata?.order_id || orderData.orderId,
          paymentId: err.metadata?.payment_id || "",
        });
        showPaymentAlert(err.description || "Payment failed. Please try again.");
        resetPayBtn();
      });

      rzp.open();
    } catch {
      showPaymentAlert("Unable to reach payment service. Please try again.");
      resetPayBtn();
    }
  });
})();
