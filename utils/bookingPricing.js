(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.StayPointPricing = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DEFAULT_GST_RATE = 0.18;
  const GST_TARIFF_SLABS = [
    { maxNightlyRate: 7500, rate: 0.05 },
    { maxNightlyRate: Infinity, rate: 0.18 },
  ];
  const IST_TIMEZONE = "Asia/Kolkata";
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const DEFAULT_CHECKIN_HOUR_IST = 14;
  const DEFAULT_CHECKOUT_HOUR_IST = 11;
  const MS_PER_MINUTE = 60 * 1000;
  const MS_PER_HOUR = 60 * MS_PER_MINUTE;
  const MS_PER_DAY = 24 * MS_PER_HOUR;

  function toIstShiftedDate(date) {
    return new Date(date.getTime() + IST_OFFSET_MS);
  }

  function toValidDate(value) {
    if (value === undefined || value === null || value === "") return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) return null;
      const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
      if (dateOnlyMatch) {
        const y = Number(dateOnlyMatch[1]);
        const m = Number(dateOnlyMatch[2]);
        const d = Number(dateOnlyMatch[3]);
        const probe = new Date(Date.UTC(y, m - 1, d));
        if (
          probe.getUTCFullYear() === y &&
          probe.getUTCMonth() === m - 1 &&
          probe.getUTCDate() === d
        ) {
          return new Date(probe.getTime() - IST_OFFSET_MS);
        }
        return null;
      }
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function toIstMidnight(date) {
    if (!date) return null;
    const ist = toIstShiftedDate(date);
    return new Date(
      Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) -
        IST_OFFSET_MS,
    );
  }

  function parseTimeParts(timeStr, fallbackHour, fallbackMinute = 0) {
    if (typeof timeStr === "string") {
      const match = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
      if (match) {
        const hour = Number(match[1]);
        const minute = Number(match[2]);
        if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
          return { hour, minute };
        }
      }
    }
    return { hour: fallbackHour, minute: fallbackMinute };
  }

  function combineIstDateAndTime(dateValue, timeStr, fallbackHour) {
    const istDay = toIstMidnight(toValidDate(dateValue));
    if (!istDay) return null;
    const shifted = toIstShiftedDate(istDay);
    const { hour, minute } = parseTimeParts(timeStr, fallbackHour, 0);
    return new Date(
      Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate(),
        hour,
        minute,
        0,
        0,
      ) - IST_OFFSET_MS,
    );
  }

  function isIstClock(date, hour, minute = 0) {
    const ist = toIstShiftedDate(date);
    return (
      ist.getUTCHours() === hour &&
      ist.getUTCMinutes() === minute &&
      ist.getUTCSeconds() === 0 &&
      ist.getUTCMilliseconds() === 0
    );
  }

  function isDateOnlyMidnight(date) {
    return (
      isIstClock(date, 0, 0) ||
      (date.getUTCHours() === 0 &&
        date.getUTCMinutes() === 0 &&
        date.getUTCSeconds() === 0 &&
        date.getUTCMilliseconds() === 0)
    );
  }

  function formatIstDateString(dateValue = new Date()) {
    const date = toValidDate(dateValue);
    if (!date) return "";
    const ist = toIstShiftedDate(date);
    const y = ist.getUTCFullYear();
    const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
    const d = String(ist.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function resolveIndianHotelGstRate({
    nightlyRate = 0,
    gstRate,
    preserveStoredGstRate = false,
  } = {}) {
    if (
      preserveStoredGstRate &&
      gstRate !== undefined &&
      gstRate !== null &&
      gstRate !== "" &&
      Number.isFinite(Number(gstRate))
    ) {
      const parsed = Number(gstRate);
      if (parsed >= 0 && parsed <= 1) return parsed;
    }

    const tariff = Math.max(0, Number(nightlyRate) || 0);
    if (tariff <= 0) return 0;
    const matched = GST_TARIFF_SLABS.find((slab) => tariff <= slab.maxNightlyRate);
    return matched ? matched.rate : DEFAULT_GST_RATE;
  }

  function formatGstPercent(rate) {
    return Number((Math.max(0, Number(rate) || 0) * 100).toFixed(2));
  }

  function formatDurationLabel({
    isCustomDuration,
    nights,
    durationMinutes,
  }) {
    if (!isCustomDuration) {
      return `${nights} ${nights === 1 ? "night" : "nights"}`;
    }
    if (durationMinutes < 60) {
      return `${durationMinutes} ${durationMinutes === 1 ? "min" : "mins"}`;
    }
    if (durationMinutes >= 24 * 60) {
      const totalDays = Math.floor(durationMinutes / (24 * 60));
      const remTotalMins = durationMinutes % (24 * 60);
      if (remTotalMins === 0) {
        return `${totalDays} ${totalDays === 1 ? "day" : "days"}`;
      }
      const remH = Math.floor(remTotalMins / 60);
      const remM = remTotalMins % 60;
      if (remM === 0) {
        return `${totalDays} ${totalDays === 1 ? "day" : "days"} ${remH} ${remH === 1 ? "hr" : "hrs"}`;
      }
      return remH > 0
        ? `${totalDays}d ${remH}h ${remM}m`
        : `${totalDays}d ${remM}m`;
    }
    if (durationMinutes % 60 === 0) {
      const hours = durationMinutes / 60;
      return `${hours} ${hours === 1 ? "hour" : "hours"}`;
    }
    const wholeHours = Math.floor(durationMinutes / 60);
    const remMinutes = durationMinutes % 60;
    return `${wholeHours}h ${remMinutes}m`;
  }

  function computeCustomBillableUnits({ durationMinutes, dayDiff }) {
    const minsPerDay = 24 * 60;
    const wholeDays = Math.floor(durationMinutes / minsPerDay);
    const remMinutes = durationMinutes % minsPerDay;
    let extraUnit = 0;
    if (remMinutes > 0) {
      if (remMinutes <= 6 * 60) {
        extraUnit = 0.25;
      } else if (remMinutes <= 12 * 60) {
        extraUnit = 0.5;
      } else {
        extraUnit = 1;
      }
    }
    const units = wholeDays + extraUnit;
    return dayDiff >= 1 ? Math.max(1, units) : Math.max(0.25, units);
  }

  function clampDiscountPercent(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(80, Math.round(n * 100) / 100);
  }

  function isWeekdayIntervalIst(startAt, endAt) {
    if (!startAt || !endAt || endAt <= startAt) return false;
    const startDay = toIstMidnight(startAt);
    const endDay = toIstMidnight(endAt);
    const spanDays = Math.round((endDay.getTime() - startDay.getTime()) / MS_PER_DAY);
    if (spanDays <= 0) {
      const dow = toIstShiftedDate(startDay).getUTCDay();
      return dow >= 1 && dow <= 4; // Mon-Thu
    }
    for (let i = 0; i < spanDays; i += 1) {
      const d = toIstShiftedDate(new Date(startDay.getTime() + i * MS_PER_DAY));
      const dow = d.getUTCDay();
      if (dow < 1 || dow > 4) return false;
    }
    return true;
  }

  /**
   * Computes single best non-stackable discount (never double-discounts).
   */
  function computeApplicableDiscount({ discounts, billableUnits }) {
    if (!discounts || typeof discounts !== "object") {
      return { percent: 0, label: "", type: null };
    }
    const candidates = [];
    const weeklyPct = clampDiscountPercent(discounts.weeklyPercent);
    const longStay3Pct = clampDiscountPercent(discounts.longStay3Percent);

    if (weeklyPct > 0 && billableUnits >= 7) {
      candidates.push({
        type: "weekly",
        percent: weeklyPct,
        label: `Weekly discount (${weeklyPct}%)`,
      });
    }
    if (longStay3Pct > 0 && billableUnits >= 3) {
      candidates.push({
        type: "long_stay_3",
        percent: longStay3Pct,
        label: `3+ nights discount (${longStay3Pct}%)`,
      });
    }
    if (!candidates.length) {
      return { percent: 0, label: "", type: null };
    }
    candidates.sort((a, b) => b.percent - a.percent);
    return candidates[0];
  }

  /**
   * Single unified pricing quote function for search, checkout, bookings, emails, and receipts.
   * Accepts either explicit interval inputs ({ nightlyRate, startAt, endAt, checkIn, checkOut, startTime, endTime })
   * or a booking-like object ({ listing, startAt, endAt, checkIn, checkOut, totalAmount }).
   */
  function priceQuote(input = {}) {
    const rawNightly =
      input.nightlyRate ??
      input.price ??
      input.listing?.price ??
      0;
    const nightlyRate = Math.max(0, Number(rawNightly) || 0);

    let startAt = toValidDate(input.startAt);
    let endAt = toValidDate(input.endAt);

    if (!startAt && input.checkIn) {
      const parsedCheckIn = toValidDate(input.checkIn);
      if (parsedCheckIn) {
        startAt = input.startTime
          ? combineIstDateAndTime(parsedCheckIn, input.startTime, DEFAULT_CHECKIN_HOUR_IST)
          : isDateOnlyMidnight(parsedCheckIn)
            ? combineIstDateAndTime(parsedCheckIn, null, DEFAULT_CHECKIN_HOUR_IST)
            : parsedCheckIn;
      }
    }
    if (!endAt && input.checkOut) {
      const parsedCheckOut = toValidDate(input.checkOut);
      if (parsedCheckOut) {
        endAt = input.endTime
          ? combineIstDateAndTime(parsedCheckOut, input.endTime, DEFAULT_CHECKOUT_HOUR_IST)
          : isDateOnlyMidnight(parsedCheckOut)
            ? combineIstDateAndTime(parsedCheckOut, null, DEFAULT_CHECKOUT_HOUR_IST)
            : parsedCheckOut;
      }
    }

    let durationMs;
    let isCustomDuration = false;
    let nights = 1;
    let billableUnits = 1;

    if (startAt && endAt && endAt > startAt) {
      durationMs = endAt.getTime() - startAt.getTime();
      const startDay = toIstMidnight(startAt);
      const endDay = toIstMidnight(endAt);
      const dayDiff = Math.round((endDay.getTime() - startDay.getTime()) / MS_PER_DAY);
      const isStandardTurnover =
        dayDiff >= 1 &&
        isIstClock(startAt, DEFAULT_CHECKIN_HOUR_IST, 0) &&
        isIstClock(endAt, DEFAULT_CHECKOUT_HOUR_IST, 0);
      const isMidnightSpan =
        dayDiff >= 1 &&
        isDateOnlyMidnight(startAt) &&
        isDateOnlyMidnight(endAt);

      if (isStandardTurnover || isMidnightSpan) {
        nights = dayDiff;
        billableUnits = dayDiff;
        isCustomDuration = false;
      } else {
        isCustomDuration = true;
        const customMinutes = Math.max(1, Math.round(durationMs / MS_PER_MINUTE));
        billableUnits = computeCustomBillableUnits({
          durationMinutes: customMinutes,
          dayDiff,
        });
        nights = Math.max(1, Math.ceil(billableUnits));
      }
    } else {
      const fallbackNights = Math.max(1, Math.round(Number(input.nights) || 1));
      nights = fallbackNights;
      billableUnits = fallbackNights;
      durationMs = fallbackNights * MS_PER_DAY;
    }

    const durationMinutes = Math.max(1, Math.round(durationMs / MS_PER_MINUTE));
    const durationHours = Number((durationMinutes / 60).toFixed(2));
    const durationLabel = formatDurationLabel({
      isCustomDuration,
      nights,
      durationMinutes,
      durationHours,
    });

    const roomsBooked = Math.max(
      1,
      Math.min(500, Math.floor(Number(input.roomsBooked ?? 1) || 1)),
    );
    const rawBaseRoomSubtotal =
      nightlyRate > 0
        ? Math.max(1, Math.round(nightlyRate * billableUnits * roomsBooked))
        : 0;
    const childChargeAmount =
      input.childChargeAmount !== undefined && input.childChargeAmount !== null
        ? Math.max(0, Math.round(Number(input.childChargeAmount) || 0))
        : 0;
    const infantChargeAmount =
      input.infantChargeAmount !== undefined && input.infantChargeAmount !== null
        ? Math.max(0, Math.round(Number(input.infantChargeAmount) || 0))
        : 0;
    const rawBaseSubtotal =
      rawBaseRoomSubtotal > 0
        ? rawBaseRoomSubtotal + childChargeAmount + infantChargeAmount
        : 0;

    const hasStoredTotal =
      input.totalAmount !== undefined &&
      input.totalAmount !== null &&
      Number.isFinite(Number(input.totalAmount)) &&
      Number(input.totalAmount) > 0;
    const hasStoredSubtotal =
      input.subtotal !== undefined &&
      input.subtotal !== null &&
      Number.isFinite(Number(input.subtotal)) &&
      Number(input.subtotal) >= 0;
    const hasStoredGstAmount =
      input.gstAmount !== undefined &&
      input.gstAmount !== null &&
      Number.isFinite(Number(input.gstAmount)) &&
      Number(input.gstAmount) >= 0;

    let baseSubtotal = rawBaseSubtotal;
    let discountPercent = 0;
    let discountLabel = "";
    let discountAmount = 0;

    if (
      hasStoredTotal &&
      input.discountPercent !== undefined &&
      input.discountPercent !== null
    ) {
      discountPercent = clampDiscountPercent(input.discountPercent);
      discountLabel = String(input.discountLabel || "");
      discountAmount = Math.max(0, Math.round(Number(input.discountAmount || 0)));
      if (input.baseSubtotal !== undefined && input.baseSubtotal !== null) {
        baseSubtotal = Math.max(0, Math.round(Number(input.baseSubtotal)));
      }
    } else if (!input.disableDiscounts && rawBaseSubtotal > 0) {
      const bestDiscount = computeApplicableDiscount({
        discounts: input.discounts || input.listing?.discounts,
        billableUnits,
        startAt,
        endAt,
      });
      if (bestDiscount.percent > 0) {
        discountPercent = bestDiscount.percent;
        discountLabel = bestDiscount.label;
        discountAmount = Math.min(
          Math.max(0, rawBaseSubtotal - 1),
          Math.round((rawBaseSubtotal * discountPercent) / 100),
        );
      }
    }

    const computedSubtotal =
      rawBaseSubtotal > 0 ? Math.max(1, rawBaseSubtotal - discountAmount) : 0;
    const effectiveNightlyForGst =
      billableUnits > 0 && discountAmount > 0
        ? Math.round(computedSubtotal / (billableUnits * roomsBooked))
        : nightlyRate;

    const gstRate = resolveIndianHotelGstRate({
      nightlyRate: effectiveNightlyForGst,
      gstRate: input.gstRate,
      preserveStoredGstRate: hasStoredTotal,
    });
    const gstPercent = formatGstPercent(gstRate);
    const gstLabel =
      gstRate > 0 ? `GST (${gstPercent}%)` : "GST (0%)";
    const gstSummaryLabel =
      gstRate > 0 ? `${gstPercent}% GST` : "0% GST";

    const computedGst = Math.round(computedSubtotal * gstRate);
    const computedTotal = computedSubtotal + computedGst;

    let subtotal = computedSubtotal;
    let gstAmount = computedGst;
    let totalAmount = computedTotal;

    if (hasStoredTotal) {
      const storedTotal = Math.max(0, Math.round(Number(input.totalAmount)));
      if (hasStoredSubtotal && hasStoredGstAmount) {
        totalAmount = storedTotal;
        subtotal = Math.round(Number(input.subtotal));
        gstAmount = Math.round(Number(input.gstAmount));
      } else if (nightlyRate > 0 && Math.abs(computedTotal - storedTotal) <= 1) {
        subtotal = computedSubtotal;
        totalAmount = storedTotal;
        gstAmount = Math.max(0, storedTotal - subtotal);
      } else {
        totalAmount = storedTotal;
        subtotal = Math.round(storedTotal / (1 + gstRate));
        gstAmount = Math.max(0, storedTotal - subtotal);
      }
    }

    const perNightGstRate = resolveIndianHotelGstRate({
      nightlyRate,
      gstRate: input.gstRate,
      preserveStoredGstRate: hasStoredTotal,
    });
    const perNightAllIn =
      nightlyRate > 0 ? nightlyRate + Math.round(nightlyRate * perNightGstRate) : 0;
    const platformCommissionRate =
      input.platformCommissionRate !== undefined &&
      input.platformCommissionRate !== null
        ? Math.max(0, Math.min(1, Number(input.platformCommissionRate)))
        : 0.1;
    const platformCommissionAmount = Math.round(subtotal * platformCommissionRate);
    const hostNetEarnings = Math.max(0, totalAmount - platformCommissionAmount);

    return {
      startAt,
      endAt,
      durationMs,
      durationMinutes,
      durationHours,
      nights,
      roomsBooked,
      billableUnits,
      isCustomDuration,
      durationLabel,
      nightlyRate,
      perNightAllIn,
      childChargeAmount,
      infantChargeAmount,
      baseSubtotal,
      discountPercent,
      discountLabel,
      discountAmount,
      subtotal,
      gstRate,
      gstPercent,
      gstLabel,
      gstSummaryLabel,
      gstAmount,
      totalAmount,
      platformCommissionRate,
      platformCommissionAmount,
      hostNetEarnings,
      lineItems: [
        {
          key: "base",
          label: `Stay charge (${durationLabel})`,
          amount: baseSubtotal,
        },
        ...(discountAmount > 0
          ? [
              {
                key: "discount",
                label: discountLabel || `Discount (${discountPercent}%)`,
                amount: -discountAmount,
              },
            ]
          : []),
        {
          key: "gst",
          label: gstLabel,
          amount: gstAmount,
        },
        {
          key: "total",
          label: "All-in total",
          amount: totalAmount,
        },
      ],
    };
  }

  function computeGuestCancellationDetails(booking, now = new Date()) {
    const checkInDate = new Date(booking?.startAt || booking?.checkIn);
    const currentDate = new Date(now);
    if (
      Number.isNaN(checkInDate.getTime()) ||
      Number.isNaN(currentDate.getTime())
    ) {
      throw new Error("Cannot calculate cancellation fee without valid dates.");
    }

    const checkInDay = toIstMidnight(checkInDate).getTime();
    const currentDay = toIstMidnight(currentDate).getTime();
    const daysUntilCheckIn = Math.round(
      (checkInDay - currentDay) / MS_PER_DAY,
    );
    const { subtotal, gstAmount, totalAmount } = priceQuote(booking);

    let cancellationFee;
    let tierCode;
    let feeRuleLabel;
    let feeCalculationDetail;
    const daysLabel =
      daysUntilCheckIn < 0
        ? "After check-in date"
        : daysUntilCheckIn === 0
          ? "Check-in is today"
          : `${daysUntilCheckIn} calendar ${daysUntilCheckIn === 1 ? "day" : "days"} before check-in`;

    if (daysUntilCheckIn < 0) {
      cancellationFee = totalAmount;
      tierCode = "past_checkin";
      feeRuleLabel = "After check-in date (non-refundable)";
      feeCalculationDetail = `Your check-in date has already passed, so this booking is non-refundable (cancellation charge: ₹${cancellationFee.toLocaleString("en-IN")}).`;
    } else if (daysUntilCheckIn >= 7) {
      cancellationFee = 0;
      tierCode = "free";
      feeRuleLabel = "Free cancellation (7+ calendar days before check-in)";
      feeCalculationDetail = `Your check-in is ${daysUntilCheckIn} calendar days away (7+ days slab), so ₹0 cancellation charge applies and ₹${totalAmount.toLocaleString("en-IN")} will be refunded in full.`;
    } else if (daysUntilCheckIn >= 2) {
      const uncappedTenPercent = Math.round(subtotal * 0.1);
      cancellationFee = Math.min(500, uncappedTenPercent);
      tierCode = "moderate_10";
      feeRuleLabel = "10% of stay subtotal (capped at ₹500) · 2–6 days before check-in";
      feeCalculationDetail = `Your check-in is ${daysUntilCheckIn} calendar days away (2–6 days slab). Charge = 10% of ₹${subtotal.toLocaleString("en-IN")} stay subtotal${uncappedTenPercent > 500 ? " (capped at ₹500)" : ""} = ₹${cancellationFee.toLocaleString("en-IN")}. GST of ₹${gstAmount.toLocaleString("en-IN")} is refunded in full.`;
    } else {
      cancellationFee = Math.round(subtotal * 0.5);
      tierCode = "late_50";
      feeRuleLabel = "50% of stay subtotal · Less than 2 days before check-in";
      feeCalculationDetail = `Your check-in is ${daysUntilCheckIn === 0 ? "today" : "1 calendar day away"} (under 2 days slab). Charge = 50% of ₹${subtotal.toLocaleString("en-IN")} stay subtotal = ₹${cancellationFee.toLocaleString("en-IN")}. GST of ₹${gstAmount.toLocaleString("en-IN")} is refunded in full.`;
    }

    return {
      daysUntilCheckIn,
      daysLabel,
      subtotal,
      gstAmount,
      totalPaid: totalAmount,
      cancellationFee,
      refundAmount: Math.max(0, totalAmount - cancellationFee),
      tierCode,
      feeRuleLabel,
      feeCalculationDetail,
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

  function formatIstDisplayDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: IST_TIMEZONE,
    });
  }

  function formatIstDisplayDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const dateStr = date.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: IST_TIMEZONE,
    });
    const ist = toIstShiftedDate(date);
    const hours = String(ist.getUTCHours()).padStart(2, "0");
    const mins = String(ist.getUTCMinutes()).padStart(2, "0");
    return `${dateStr}, ${hours}:${mins} IST`;
  }

  function formatBookingRef(bookingId) {
    return String(bookingId || "").slice(-8).toUpperCase();
  }

  return {
    GST_RATE: DEFAULT_GST_RATE,
    GST_TARIFF_SLABS,
    IST_TIMEZONE,
    IST_OFFSET_MS,
    DEFAULT_CHECKIN_HOUR_IST,
    DEFAULT_CHECKOUT_HOUR_IST,
    DEFAULT_CHECKIN_HOUR_UTC: DEFAULT_CHECKIN_HOUR_IST,
    DEFAULT_CHECKOUT_HOUR_UTC: DEFAULT_CHECKOUT_HOUR_IST,
    resolveIndianHotelGstRate,
    computeApplicableDiscount,
    priceQuote,
    computeGuestCancellationDetails,
    computeRefundDetails,
    formatIstDateString,
    formatIstDisplayDate,
    formatIstDisplayDateTime,
    formatUtcDisplayDate: formatIstDisplayDate,
    formatUtcDisplayDateTime: formatIstDisplayDateTime,
    formatBookingRef,
  };
});
