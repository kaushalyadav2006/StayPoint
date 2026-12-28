(() => {
  const container = document.getElementById("bookingExtensionBox");
  if (!container) return;

  const bookingId = container.dataset.bookingId;
  const triggerButtons = container.querySelectorAll("[data-extension-type]");
  const loadingEl = document.getElementById("extensionLoading");
  const statusAlertEl = document.getElementById("extensionStatusAlert");

  const quoteCard = document.getElementById("extensionQuoteCard");
  const quoteTitle = document.getElementById("extensionQuoteTitle");
  const quoteNewEnd = document.getElementById("extensionQuoteNewEnd");
  const quoteRuleLabel = document.getElementById("extensionQuoteRuleLabel");
  const quoteFormula = document.getElementById("extensionQuoteFormula");
  const quoteRoomRate = document.getElementById("extensionQuoteRoomRate");
  const quoteDuration = document.getElementById("extensionQuoteDuration");
  const quoteBaseRow = document.getElementById("extensionQuoteBaseRow");
  const quoteBase = document.getElementById("extensionQuoteBase");
  const quoteDiscountRow = document.getElementById("extensionQuoteDiscountRow");
  const quoteDiscountLabel = document.getElementById("extensionQuoteDiscountLabel");
  const quoteDiscount = document.getElementById("extensionQuoteDiscount");
  const quoteSubtotal = document.getElementById("extensionQuoteSubtotal");
  const quoteGstLabel = document.getElementById("extensionQuoteGstLabel");
  const quoteGst = document.getElementById("extensionQuoteGst");
  const quoteTotal = document.getElementById("extensionQuoteTotal");
  const roomChangeEl = document.getElementById("extensionRoomChangeWarning");
  const countdownEl = document.getElementById("extensionHoldCountdown");
  const payBtn = document.getElementById("extensionPayBtn");

  const fallbackCard = document.getElementById("extensionFallbackCard");
  const fallbackMessageEl = document.getElementById("extensionFallbackMessage");
  const partialBox = document.getElementById("extensionPartialBox");
  const partialMessageEl = document.getElementById("extensionPartialMessage");
  const partialPriceEl = document.getElementById("extensionPartialPrice");
  const acceptPartialBtn = document.getElementById("extensionAcceptPartialBtn");
  const nearbyLink = document.getElementById("extensionNearbyLink");

  let isBusy = false;
  let selectedRequest = null;
  let partialSuggestionData = null;
  let activeHold = null;
  let countdownInterval = null;

  function formatInr(amount) {
    return `₹ ${Number(amount || 0).toLocaleString("en-IN")}`;
  }

  function formatIstDateTime(isoStr) {
    if (!isoStr) return "";
    if (
      window.StayPointPricing &&
      typeof window.StayPointPricing.formatIstDisplayDateTime === "function"
    ) {
      return window.StayPointPricing.formatIstDisplayDateTime(isoStr);
    }
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return isoStr;
    return `${dt.toLocaleString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    })} IST`;
  }

  function clearCountdown() {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
  }

  function startHoldCountdown(expiresAtIso) {
    clearCountdown();
    if (!countdownEl || !expiresAtIso) return;
    const expiresMs = Date.parse(expiresAtIso);
    if (Number.isNaN(expiresMs)) return;

    function tick() {
      const remainingSec = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
      const mins = String(Math.floor(remainingSec / 60)).padStart(2, "0");
      const secs = String(remainingSec % 60).padStart(2, "0");
      if (remainingSec <= 0) {
        clearCountdown();
        countdownEl.hidden = false;
        countdownEl.textContent =
          "Your 15-minute extension hold has expired. Check availability again to continue.";
        if (payBtn) payBtn.disabled = true;
        activeHold = null;
        return;
      }
      countdownEl.hidden = false;
      countdownEl.textContent = `Room extension held for ${mins}:${secs} while you complete payment.`;
    }

    tick();
    countdownInterval = setInterval(tick, 1000);
  }

  function showStatus(message, type = "error") {
    if (!statusAlertEl) return;
    statusAlertEl.textContent = message;
    statusAlertEl.className = `booking-payment-alert is-${type}`;
    statusAlertEl.hidden = false;
  }

  function hideStatus() {
    if (!statusAlertEl) return;
    statusAlertEl.hidden = true;
    statusAlertEl.textContent = "";
  }

  function setLoading(loading) {
    isBusy = loading;
    if (loadingEl) loadingEl.hidden = !loading;
    triggerButtons.forEach((btn) => {
      btn.disabled = loading;
    });
    if (payBtn) payBtn.disabled = loading;
    if (acceptPartialBtn) acceptPartialBtn.disabled = loading;
  }

  function renderAvailableQuote(data) {
    if (!quoteCard) return;
    fallbackCard.hidden = true;
    quoteCard.hidden = false;
    const totalPayable =
      data.amountInPaise !== undefined && data.amountInPaise !== null
        ? Math.round(Number(data.amountInPaise) / 100)
        : Number(data.totalAmount ?? data.amount ?? 0);

    if (quoteTitle) quoteTitle.textContent = `Extend by ${data.durationLabel}`;
    if (quoteNewEnd && (data.newEndAt || data.endAt)) {
      quoteNewEnd.textContent = `New check-out: ${formatIstDateTime(data.newEndAt || data.endAt)}`;
    }
    if (quoteRoomRate) {
      const nRate = Number(data.nightlyRate || 0);
      quoteRoomRate.textContent =
        nRate > 0 ? `${formatInr(nRate)}/night` : "Standard rate";
    }
    if (quoteDuration) {
      quoteDuration.textContent = `+${data.durationLabel || "custom"}`;
    }
    if (quoteRuleLabel) {
      if (data.pricingRuleLabel) {
        quoteRuleLabel.textContent = data.pricingRuleLabel;
        quoteRuleLabel.hidden = false;
      } else {
        quoteRuleLabel.hidden = true;
      }
    }
    if (quoteFormula) {
      if (data.pricingFormulaDetail) {
        quoteFormula.textContent = `Calculation: ${data.pricingFormulaDetail}`;
        quoteFormula.hidden = false;
      } else {
        quoteFormula.hidden = true;
      }
    }
    const baseAmt = Number(data.baseSubtotal || data.subtotal || 0);
    const discAmt = Number(data.discountAmount || 0);
    if (quoteBaseRow) {
      if (discAmt > 0 && baseAmt > 0) {
        if (quoteBase) quoteBase.textContent = formatInr(baseAmt);
        quoteBaseRow.hidden = false;
      } else {
        quoteBaseRow.hidden = true;
      }
    }
    if (quoteDiscountRow) {
      if (discAmt > 0) {
        if (quoteDiscountLabel) {
          quoteDiscountLabel.textContent = data.discountLabel || `Discount (${data.discountPercent}%)`;
        }
        if (quoteDiscount) quoteDiscount.textContent = `- ${formatInr(discAmt)}`;
        quoteDiscountRow.hidden = false;
      } else {
        quoteDiscountRow.hidden = true;
      }
    }
    if (quoteSubtotal) quoteSubtotal.textContent = formatInr(data.subtotal);
    if (quoteGstLabel) quoteGstLabel.textContent = data.gstLabel || "GST";
    if (quoteGst) quoteGst.textContent = formatInr(data.gstAmount);
    if (quoteTotal) quoteTotal.textContent = formatInr(totalPayable);

    if (roomChangeEl) {
      if (data.roomChangeRequired && data.roomChangeNotice) {
        roomChangeEl.textContent = data.roomChangeNotice;
        roomChangeEl.hidden = false;
      } else {
        roomChangeEl.hidden = true;
      }
    }

    if (payBtn) {
      payBtn.disabled = false;
      payBtn.innerHTML = `<span>Pay ${formatInr(data.totalAmount)} &amp; Extend</span><i class="fa-solid fa-lock" aria-hidden="true"></i>`;
    }
  }

  function renderUnavailableFallback(data) {
    if (!fallbackCard) return;
    quoteCard.hidden = true;
    fallbackCard.hidden = false;
    if (fallbackMessageEl) {
      fallbackMessageEl.textContent =
        data.message || "Rooms are unavailable for the full requested extension.";
    }

    partialSuggestionData = data.partialSuggestion || null;
    if (partialBox && partialSuggestionData && partialSuggestionData.available) {
      partialBox.hidden = false;
      if (partialMessageEl) {
        partialMessageEl.textContent = partialSuggestionData.message;
      }
      if (partialPriceEl) {
        const roomNote = partialSuggestionData.roomChangeNotice
          ? ` · ${partialSuggestionData.roomChangeNotice}`
          : "";
        partialPriceEl.textContent = `Partial quote: ${formatInr(partialSuggestionData.totalAmount)} (incl. ${partialSuggestionData.gstLabel})${roomNote}`;
      }
    } else if (partialBox) {
      partialBox.hidden = true;
    }

    if (nearbyLink && data.nearbyStays?.redirectUrl) {
      nearbyLink.href = data.nearbyStays.redirectUrl;
      nearbyLink.textContent =
        data.nearbyStays.ctaLabel || "View available nearby stays";
      nearbyLink.hidden = false;
    } else if (nearbyLink) {
      nearbyLink.hidden = true;
    }
  }

  async function checkAvailability(requestPayload) {
    if (isBusy || !bookingId) return;
    hideStatus();
    clearCountdown();
    if (countdownEl) countdownEl.hidden = true;
    setLoading(true);
    try {
      const res = await fetch(`/bookings/${bookingId}/extensions/check`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(requestPayload),
      });
      const data = await res.json();
      const slotEl = requestPayload?.type
        ? container.querySelector(`[data-extension-price-slot="${requestPayload.type}"]`)
        : null;
      if (res.status === 409 || !data.available) {
        if (slotEl) slotEl.textContent = "Unavailable";
        selectedRequest = null;
        renderUnavailableFallback(data);
        return;
      }
      if (!res.ok || !data.ok) {
        showStatus(data.message || "Could not check extension availability.");
        return;
      }
      if (slotEl) {
        const slotAmt =
          data.amountInPaise !== undefined && data.amountInPaise !== null
            ? Math.round(Number(data.amountInPaise) / 100)
            : Number(data.totalAmount ?? data.amount ?? 0);
        if (slotAmt > 0) slotEl.textContent = `${formatInr(slotAmt)} incl. GST`;
      }
      selectedRequest = {
        type: data.extensionType || requestPayload.type,
        endAt: data.newEndAt,
      };
      renderAvailableQuote(data);
    } catch {
      showStatus("Network error while checking availability. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function reportExtensionAbort(holdId, reason) {
    if (!bookingId || !holdId) return;
    try {
      await fetch(`/bookings/${bookingId}/extensions/${holdId}/fail`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
    } catch {
      // Non-blocking release telemetry
    }
  }

  async function startExtensionPayment(requestPayload) {
    if (isBusy || !bookingId || !requestPayload) return;
    hideStatus();
    setLoading(true);

    try {
      const holdRes = await fetch(`/bookings/${bookingId}/extensions/hold`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(requestPayload),
      });
      let holdData = null;
      const contentType = holdRes.headers?.get("content-type") || "";
      if (contentType.includes("application/json")) {
        holdData = await holdRes.json();
      } else {
        const rawText = await holdRes.text();
        try {
          holdData = JSON.parse(rawText);
        } catch {
          holdData = { ok: false, message: `Server returned status ${holdRes.status}. Please refresh and try again.` };
        }
      }

      if (holdRes.status === 409 || !holdRes.ok || !holdData?.ok) {
        if (holdData?.nearbyStays || holdData?.partialSuggestion) {
          renderUnavailableFallback(holdData);
        } else {
          showStatus(holdData?.message || "Unable to hold room for extension.");
        }
        setLoading(false);
        return;
      }

      if (typeof window.Razorpay !== "function") {
        await reportExtensionAbort(holdData.holdId, "Razorpay script unavailable");
        showStatus("Razorpay Checkout failed to load. Refresh and try again.");
        setLoading(false);
        return;
      }

      activeHold = holdData;
      renderAvailableQuote(holdData);
      startHoldCountdown(holdData.expiresAt);

      const rzp = new window.Razorpay({
        key: holdData.keyId,
        amount: holdData.amountInPaise,
        currency: holdData.currency || "INR",
        name: "StayPoint",
        description: `Extend stay (${holdData.durationLabel})`,
        order_id: holdData.orderId,
        prefill: holdData.prefill || {},
        theme: { color: "#ff385c" },
        handler: async (paymentResponse) => {
          showStatus("Verifying payment and updating your booking...", "info");
          try {
            const verifyRes = await fetch(
              `/bookings/${bookingId}/extensions/${holdData.holdId}/verify`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Accept: "application/json",
                },
                body: JSON.stringify(paymentResponse),
              },
            );
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok || !verifyData.ok) {
              showStatus(
                verifyData.message || "Extension payment verification failed.",
              );
              setLoading(false);
              return;
            }
            clearCountdown();
            showStatus(
              verifyData.roomChangeNotice
                ? `Stay extended! ${verifyData.roomChangeNotice}`
                : "Stay extended successfully! Refreshing details...",
              "success",
            );
            window.location.reload();
          } catch {
            showStatus(
              "Payment succeeded, but verification hit a network error. Please refresh shortly.",
            );
            setLoading(false);
          }
        },
        modal: {
          ondismiss: async () => {
            clearCountdown();
            await reportExtensionAbort(holdData.holdId, "Guest closed payment modal");
            showStatus(
              "Extension payment cancelled. Your original booking remains unchanged.",
              "info",
            );
            setLoading(false);
          },
        },
      });

      rzp.on("payment.failed", async (failureEvent) => {
        clearCountdown();
        const reason =
          failureEvent?.error?.description || "Extension payment failed";
        await reportExtensionAbort(holdData.holdId, reason);
        showStatus(`${reason}. Your original booking remains safe.`);
        setLoading(false);
      });

      rzp.open();
    } catch {
      showStatus("Unable to start extension payment. Please try again.");
      setLoading(false);
    }
  }

  triggerButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const type = btn.dataset.extensionType;
      triggerButtons.forEach((b) => b.classList.toggle("is-active", b === btn));
      checkAvailability({ type });
    });
  });

  payBtn?.addEventListener("click", () => {
    if (!selectedRequest) return;
    startExtensionPayment(selectedRequest);
  });

  acceptPartialBtn?.addEventListener("click", () => {
    if (!partialSuggestionData?.endAt) return;
    selectedRequest = {
      type: "partial",
      endAt: partialSuggestionData.endAt,
    };
    startExtensionPayment(selectedRequest);
  });

  if (container.dataset.activeHoldExpiresAt) {
    startHoldCountdown(container.dataset.activeHoldExpiresAt);
  }
})();
