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
    { maxNightlyRate: 1000, rate: 0 },
    { maxNightlyRate: 7500, rate: 0.05 },
    { maxNightlyRate: Infinity, rate: 0.18 },
  ];
  const DEFAULT_CHECKIN_HOUR_UTC = 14;
  const DEFAULT_CHECKOUT_HOUR_UTC = 11;
  const MS_PER_MINUTE = 60 * 1000;
  const MS_PER_HOUR = 60 * MS_PER_MINUTE;
  const MS_PER_DAY = 24 * MS_PER_HOUR;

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
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (
          dt.getUTCFullYear() === y &&
          dt.getUTCMonth() === m - 1 &&
          dt.getUTCDate() === d
        ) {
          return dt;
        }
        return null;
      }
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function toUtcMidnight(date) {
    if (!date) return null;
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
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

  function combineUtcDateAndTime(dateValue, timeStr, fallbackHour) {
    const utcDay = toUtcMidnight(toValidDate(dateValue));
    if (!utcDay) return null;
    const { hour, minute } = parseTimeParts(timeStr, fallbackHour, 0);
    return new Date(
      Date.UTC(
        utcDay.getUTCFullYear(),
        utcDay.getUTCMonth(),
        utcDay.getUTCDate(),
        hour,
        minute,
        0,
        0,
      ),
    );
  }

  function isUtcClock(date, hour, minute = 0) {
    return (
      date.getUTCHours() === hour &&
      date.getUTCMinutes() === minute &&
      date.getUTCSeconds() === 0 &&
      date.getUTCMilliseconds() === 0
    );
  }

  function resolveIndianHotelGstRate({ nightlyRate = 0, gstRate, listing } = {}) {
    const rawOverride =
      gstRate !== undefined && gstRate !== null && gstRate !== ""
        ? gstRate
        : listing?.gstRate;
    if (
      rawOverride !== undefined &&
      rawOverride !== null &&
      rawOverride !== "" &&
      Number.isFinite(Number(rawOverride))
    ) {
      const parsed = Number(rawOverride);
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

  function isWeekdayIntervalUtc(startAt, endAt) {
    if (!startAt || !endAt || endAt <= startAt) return false;
    const startDay = toUtcMidnight(startAt);
    const endDay = toUtcMidnight(endAt);
    const spanDays = Math.round((endDay.getTime() - startDay.getTime()) / MS_PER_DAY);
    if (spanDays <= 0) {
      const dow = startDay.getUTCDay();
      return dow >= 1 && dow <= 4; // Mon-Thu
    }
    for (let i = 0; i < spanDays; i += 1) {
      const d = new Date(startDay.getTime() + i * MS_PER_DAY);
      const dow = d.getUTCDay();
      if (dow < 1 || dow > 4) return false;
    }
    return true;
  }

  /**
   * Computes single best non-stackable discount (never double-discounts).
   */
  function computeApplicableDiscount({ discounts, billableUnits, startAt, endAt }) {
    if (!discounts || typeof discounts !== "object") {
      return { percent: 0, label: "", type: null };
    }
    const candidates = [];
    const monthlyPct = clampDiscountPercent(discounts.monthlyPercent);
    const weeklyPct = clampDiscountPercent(discounts.weeklyPercent);
    const longStay3Pct = clampDiscountPercent(discounts.longStay3Percent);
    const weekdayPct = clampDiscountPercent(discounts.weekdayPercent);

    if (monthlyPct > 0 && billableUnits >= 28) {
      candidates.push({
        type: "monthly",
        percent: monthlyPct,
        label: `Monthly discount (${monthlyPct}%)`,
      });
    }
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
    if (weekdayPct > 0 && isWeekdayIntervalUtc(startAt, endAt)) {
      candidates.push({
        type: "weekday",
        percent: weekdayPct,
        label: `Weekday stay discount (${weekdayPct}%)`,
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
          ? combineUtcDateAndTime(parsedCheckIn, input.startTime, DEFAULT_CHECKIN_HOUR_UTC)
          : isUtcClock(parsedCheckIn, 0, 0)
            ? combineUtcDateAndTime(parsedCheckIn, null, DEFAULT_CHECKIN_HOUR_UTC)
            : parsedCheckIn;
      }
    }
    if (!endAt && input.checkOut) {
      const parsedCheckOut = toValidDate(input.checkOut);
      if (parsedCheckOut) {
        endAt = input.endTime
          ? combineUtcDateAndTime(parsedCheckOut, input.endTime, DEFAULT_CHECKOUT_HOUR_UTC)
          : isUtcClock(parsedCheckOut, 0, 0)
            ? combineUtcDateAndTime(parsedCheckOut, null, DEFAULT_CHECKOUT_HOUR_UTC)
            : parsedCheckOut;
      }
    }

    let durationMs;
    let isCustomDuration = false;
    let nights = 1;
    let billableUnits = 1;

    if (startAt && endAt && endAt > startAt) {
      durationMs = endAt.getTime() - startAt.getTime();
      const startDay = toUtcMidnight(startAt);
      const endDay = toUtcMidnight(endAt);
      const dayDiff = Math.round((endDay.getTime() - startDay.getTime()) / MS_PER_DAY);
      const isStandardTurnover =
        dayDiff >= 1 &&
        isUtcClock(startAt, DEFAULT_CHECKIN_HOUR_UTC, 0) &&
        isUtcClock(endAt, DEFAULT_CHECKOUT_HOUR_UTC, 0);
      const isMidnightSpan =
        dayDiff >= 1 &&
        isUtcClock(startAt, 0, 0) &&
        isUtcClock(endAt, 0, 0);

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

    const rawBaseRoomSubtotal =
      nightlyRate > 0 ? Math.max(1, Math.round(nightlyRate * billableUnits)) : 0;
    const guestPricingCfg = input.guestPricing || input.listing?.guestPricing || {};
    const childrenCount = Math.max(
      0,
      Math.floor(Number(input.children ?? input.guestCounts?.children ?? 0) || 0),
    );
    const infantsCount = Math.max(
      0,
      Math.floor(Number(input.infants ?? input.guestCounts?.infants ?? 0) || 0),
    );
    const perChildRate = Math.max(
      0,
      Math.round(Number(guestPricingCfg.extraChildChargePerNight) || 0),
    );
    const perInfantRate = Math.max(
      0,
      Math.round(Number(guestPricingCfg.extraInfantChargePerNight) || 0),
    );
    const childChargeAmount =
      input.childChargeAmount !== undefined && input.childChargeAmount !== null
        ? Math.max(0, Math.round(Number(input.childChargeAmount) || 0))
        : perChildRate > 0 && childrenCount > 0
          ? Math.round(perChildRate * childrenCount * billableUnits)
          : 0;
    const infantChargeAmount =
      input.infantChargeAmount !== undefined && input.infantChargeAmount !== null
        ? Math.max(0, Math.round(Number(input.infantChargeAmount) || 0))
        : perInfantRate > 0 && infantsCount > 0
          ? Math.round(perInfantRate * infantsCount * billableUnits)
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
        ? Math.round(computedSubtotal / billableUnits)
        : nightlyRate;

    const gstRate = resolveIndianHotelGstRate({
      nightlyRate: effectiveNightlyForGst,
      gstRate: input.gstRate,
      listing: input.listing,
    });
    const gstPercent = formatGstPercent(gstRate);
    const gstLabel =
      gstRate > 0 ? `GST (${gstPercent}%)` : "GST (0% Exempt)";
    const gstSummaryLabel =
      gstRate > 0 ? `${gstPercent}% GST` : "GST exempt (0%)";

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
      listing: input.listing,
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

    const checkInDay = Date.UTC(
      checkInDate.getUTCFullYear(),
      checkInDate.getUTCMonth(),
      checkInDate.getUTCDate(),
    );
    const currentDay = Date.UTC(
      currentDate.getUTCFullYear(),
      currentDate.getUTCMonth(),
      currentDate.getUTCDate(),
    );
    const daysUntilCheckIn = Math.round(
      (checkInDay - currentDay) / MS_PER_DAY,
    );
    const { subtotal, totalAmount } = priceQuote(booking);

    let cancellationFee;
    if (daysUntilCheckIn < 0) {
      cancellationFee = totalAmount;
    } else if (daysUntilCheckIn >= 7) {
      cancellationFee = 0;
    } else if (daysUntilCheckIn >= 2) {
      cancellationFee = Math.min(500, Math.round(subtotal * 0.1));
    } else {
      cancellationFee = Math.round(subtotal * 0.5);
    }

    return {
      daysUntilCheckIn,
      subtotal,
      totalPaid: totalAmount,
      cancellationFee,
      refundAmount: Math.max(0, totalAmount - cancellationFee),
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

  function formatUtcDisplayDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const dateStr = date.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    const hours = String(date.getUTCHours()).padStart(2, "0");
    const mins = String(date.getUTCMinutes()).padStart(2, "0");
    return `${dateStr}, ${hours}:${mins} UTC`;
  }

  function formatBookingRef(bookingId) {
    return String(bookingId || "").slice(-8).toUpperCase();
  }

  return {
    GST_RATE: DEFAULT_GST_RATE,
    GST_TARIFF_SLABS,
    DEFAULT_CHECKIN_HOUR_UTC,
    DEFAULT_CHECKOUT_HOUR_UTC,
    resolveIndianHotelGstRate,
    computeApplicableDiscount,
    priceQuote,
    computeGuestCancellationDetails,
    computeRefundDetails,
    formatUtcDisplayDate,
    formatUtcDisplayDateTime,
    formatBookingRef,
  };
});
