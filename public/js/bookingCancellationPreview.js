(() => {
  const dialog = document.getElementById("cancelBookingPreview");
  if (!dialog || typeof dialog.showModal !== "function") return;

  const openButton = document.getElementById("openCancelBookingPreview");
  const dynamicTriggers = document.querySelectorAll("[data-open-cancel-preview]");
  const closeButtons = dialog.querySelectorAll("[data-close-cancel-preview]");
  const form = dialog.querySelector("[data-cancel-form]") || dialog.querySelector("form");
  const redirectInput = dialog.querySelector("[data-cancel-redirect]");
  const submitButton = dialog.querySelector('button[type="submit"]');

  const paidBox = dialog.querySelector("[data-cancel-paid-box]");
  const unpaidBox = dialog.querySelector("[data-cancel-unpaid-box]");

  const formatInr = (val) => `₹ ${Math.max(0, Math.round(Number(val) || 0)).toLocaleString("en-IN")}`;

  const setText = (field, value) => {
    const el = dialog.querySelector(`[data-cancel-field="${field}"]`);
    if (el) el.textContent = value ?? "";
  };

  const populatePreview = (payload) => {
    if (!payload) return;
    const imgEl = dialog.querySelector('[data-cancel-field="image"]');
    if (imgEl) {
      if (payload.imageUrl) {
        imgEl.src = payload.imageUrl;
        imgEl.alt = payload.title || "StayPoint booking";
        imgEl.hidden = false;
      } else {
        imgEl.hidden = true;
      }
    }

    const locEl = dialog.querySelector('[data-cancel-field="location"]');
    if (locEl) {
      locEl.textContent = payload.location || "";
      locEl.hidden = !payload.location;
    }

    setText("title", payload.title || "StayPoint booking");
    setText("ref", payload.refLabel || "");
    setText("checkIn", payload.checkInLabel || "—");
    setText("checkOut", payload.checkOutLabel || "—");
    setText("duration", payload.durationLabel || "—");
    setText("guests", payload.guestsLabel || "—");

    const isPaid = Boolean(payload.isPaid && payload.preview);
    if (paidBox) paidBox.hidden = !isPaid;
    if (unpaidBox) unpaidBox.hidden = isPaid;

    const descEl = dialog.querySelector('[data-cancel-field="description"]');
    if (isPaid) {
      const p = payload.preview;
      setText("subtotal", formatInr(p.subtotal));
      setText("gst", formatInr(p.gstAmount));
      setText("totalPaid", formatInr(p.totalPaid));
      setText("daysLabel", p.daysLabel || "—");
      setText("feeRuleLabel", p.feeRuleLabel || "—");
      setText("cancellationFee", `- ${formatInr(p.cancellationFee)}`);
      setText("refundAmount", formatInr(p.refundAmount));
      if (descEl) {
        descEl.className = "booking-review-cancellation-estimate";
        descEl.textContent =
          p.feeCalculationDetail ||
          "The cancellation charge and refund are calculated using StayPoint's cancellation policy.";
      }
    } else {
      setText("unpaidTotal", formatInr(payload.totalAmount || 0));
      if (descEl) {
        descEl.className = "booking-review-note";
        descEl.textContent =
          "₹0 cancellation fee — no payment has been made for this booking yet, so nothing will be charged or deducted.";
      }
    }

    if (form && payload.cancelAction) {
      form.action = payload.cancelAction;
    }
    if (redirectInput && payload.redirectTo) {
      redirectInput.value = payload.redirectTo;
    }
  };

  openButton?.addEventListener("click", () => {
    dialog.showModal();
  });

  dynamicTriggers.forEach((trigger) => {
    trigger.addEventListener("click", (event) => {
      const raw = trigger.getAttribute("data-cancel-preview");
      if (!raw) return;
      try {
        const payload = JSON.parse(raw);
        event.preventDefault();
        populatePreview(payload);
        dialog.showModal();
      } catch {
        // Fall back to regular form submission if payload is malformed
      }
    });
  });

  closeButtons.forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  form?.addEventListener("submit", () => {
    if (!submitButton) return;
    submitButton.disabled = true;
    submitButton.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Cancelling...';
  });
})();
