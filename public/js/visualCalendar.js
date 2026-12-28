(() => {
  const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  function parseJsonAttr(val) {
    if (!val) return [];
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  const IST_OFFSET_MS = 330 * 60 * 1000;

  function toIsoDate(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function resolveDayState(isoDate, ranges, totalRooms) {
    const dayStart = Date.parse(`${isoDate}T00:00:00.000+05:30`);
    const dayEnd = Date.parse(`${isoDate}T23:59:59.999+05:30`);
    const todayIst = new Date(Date.now() + IST_OFFSET_MS);
    const todayIso = toIsoDate(
      todayIst.getUTCFullYear(),
      todayIst.getUTCMonth(),
      todayIst.getUTCDate(),
    );
    if (isoDate < todayIso) {
      return { state: "past", label: "Past date", remainingRooms: totalRooms };
    }

    let maxOccupied = 0;
    let hasBlockedSoldOut = false;
    let hasBookedSoldOut = false;
    let hasHeld = false;
    let hasBlockedAny = false;

    for (const seg of ranges) {
      const s = Date.parse(seg.startAt || `${seg.start}T00:00:00.000+05:30`);
      const e = Date.parse(seg.endAt || `${seg.end}T23:59:59.999+05:30`);
      if (Number.isNaN(s) || Number.isNaN(e)) continue;
      if (s < dayEnd && e > dayStart) {
        const occ = Number(seg.occupiedCount || 1);
        if (occ > maxOccupied) maxOccupied = occ;
        if (seg.status === "blocked") hasBlockedAny = true;
        if (seg.status === "held") hasHeld = true;
        if (seg.isSoldOut) {
          if (seg.status === "blocked") hasBlockedSoldOut = true;
          else hasBookedSoldOut = true;
        }
      }
    }

    const remainingRooms = Math.max(0, totalRooms - maxOccupied);
    if (hasBlockedSoldOut || (hasBlockedAny && remainingRooms === 0)) {
      return { state: "blocked", label: "Blocked by host", remainingRooms: 0 };
    }
    if (hasBookedSoldOut || remainingRooms === 0) {
      return { state: "booked", label: "Sold out / Booked", remainingRooms: 0 };
    }
    if (hasHeld && maxOccupied > 0) {
      return {
        state: totalRooms > 1 ? "partial" : "held",
        label: totalRooms > 1 ? `${remainingRooms} left (held)` : "Temporarily held",
        remainingRooms,
      };
    }
    if (maxOccupied > 0 && totalRooms > 1) {
      return {
        state: "partial",
        label: `${remainingRooms} of ${totalRooms} rooms available`,
        remainingRooms,
      };
    }
    if (maxOccupied > 0) {
      return { state: "booked", label: "Booked", remainingRooms: 0 };
    }
    return { state: "available", label: "Available", remainingRooms: totalRooms };
  }

  function mountVisualCalendar(container) {
    if (!container) return null;
    const ranges = parseJsonAttr(container.dataset.availabilityRanges);
    const totalRooms = Math.max(1, Number(container.dataset.totalRooms || 1));
    const checkInId = container.dataset.checkinInput || "checkIn";
    const checkOutId = container.dataset.checkoutInput || "checkOut";
    const checkInEl = document.getElementById(checkInId) || document.getElementById("blockCheckIn");
    const checkOutEl = document.getElementById(checkOutId) || document.getElementById("blockCheckOut");

    const nowIst = new Date(Date.now() + IST_OFFSET_MS);
    let viewYear = nowIst.getUTCFullYear();
    let viewMonth = nowIst.getUTCMonth();

    function render() {
      const firstDay = new Date(Date.UTC(viewYear, viewMonth, 1));
      const startWeekday = firstDay.getUTCDay();
      const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
      const selectedStart = checkInEl?.value || "";
      const selectedEnd = checkOutEl?.value || "";

      const wrap = document.createElement("div");
      wrap.className = "svcal-inner";

      const nav = document.createElement("div");
      nav.className = "svcal-header";

      const prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "svcal-nav-btn";
      prevBtn.setAttribute("aria-label", "Previous month");
      prevBtn.textContent = "‹";
      prevBtn.addEventListener("click", () => {
        viewMonth -= 1;
        if (viewMonth < 0) {
          viewMonth = 11;
          viewYear -= 1;
        }
        render();
      });

      const title = document.createElement("strong");
      title.className = "svcal-title";
      title.textContent = `${MONTH_NAMES[viewMonth]} ${viewYear}`;

      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "svcal-nav-btn";
      nextBtn.setAttribute("aria-label", "Next month");
      nextBtn.textContent = "›";
      nextBtn.addEventListener("click", () => {
        viewMonth += 1;
        if (viewMonth > 11) {
          viewMonth = 0;
          viewYear += 1;
        }
        render();
      });

      nav.append(prevBtn, title, nextBtn);

      const grid = document.createElement("div");
      grid.className = "svcal-grid";
      grid.setAttribute("role", "grid");
      grid.setAttribute("aria-label", `${MONTH_NAMES[viewMonth]} ${viewYear} availability`);

      for (const wd of WEEKDAYS) {
        const wdCell = document.createElement("div");
        wdCell.className = "svcal-weekday";
        wdCell.textContent = wd;
        grid.append(wdCell);
      }

      for (let i = 0; i < startWeekday; i += 1) {
        const empty = document.createElement("div");
        empty.className = "svcal-day is-empty";
        grid.append(empty);
      }

      for (let day = 1; day <= daysInMonth; day += 1) {
        const iso = toIsoDate(viewYear, viewMonth, day);
        const info = resolveDayState(iso, ranges, totalRooms);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `svcal-day is-${info.state}`;
        if (selectedStart && iso === selectedStart) btn.classList.add("is-selected-start");
        if (selectedEnd && iso === selectedEnd) btn.classList.add("is-selected-end");
        if (selectedStart && selectedEnd && iso > selectedStart && iso < selectedEnd) {
          btn.classList.add("is-selected-range");
        }
        btn.disabled = info.state === "past";
        btn.dataset.date = iso;
        btn.setAttribute("aria-label", `${iso}: ${info.label}`);
        btn.title = info.label;

        const num = document.createElement("span");
        num.className = "svcal-day-num";
        num.textContent = String(day);
        btn.append(num);

        if (info.state === "partial" && totalRooms > 1) {
          const sub = document.createElement("small");
          sub.className = "svcal-day-left";
          sub.textContent = `${info.remainingRooms}`;
          btn.append(sub);
        }

        btn.addEventListener("click", () => {
          if (!checkInEl || !checkOutEl) return;
          const stayMode = container.dataset.stayMode || "standard_night";
          const isAutoDuration =
            stayMode === "day_use_3" ||
            stayMode === "day_use_6" ||
            stayMode === "half_day_12";
          const allowSameDay = stayMode === "custom";
          if (isAutoDuration) {
            delete container.dataset.selectingEnd;
            checkInEl.value = iso;
            checkInEl.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (allowSameDay && container.dataset.selectingEnd === "true" && checkInEl.value && iso >= checkInEl.value) {
            delete container.dataset.selectingEnd;
            checkOutEl.value = iso;
            checkOutEl.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (
            !checkInEl.value ||
            (checkInEl.value && checkOutEl.value) ||
            (allowSameDay ? iso < checkInEl.value : iso <= checkInEl.value)
          ) {
            if (allowSameDay) container.dataset.selectingEnd = "true";
            else delete container.dataset.selectingEnd;
            checkInEl.value = iso;
            checkOutEl.value = "";
            checkInEl.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            delete container.dataset.selectingEnd;
            checkOutEl.value = iso;
            checkOutEl.dispatchEvent(new Event("change", { bubbles: true }));
          }
          render();
        });

        grid.append(btn);
      }

      wrap.append(nav, grid);
      container.replaceChildren(wrap);
    }

    render();
    return { refresh: render };
  }

  const instances = new WeakMap();
  window.StayPointCalendar = {
    refresh(container) {
      const target = container || document.getElementById("showVisualCalendar");
      if (!target) return;
      const inst = instances.get(target);
      if (inst) inst.refresh();
    },
  };

  document.querySelectorAll(".show-visual-calendar").forEach((el) => {
    const inst = mountVisualCalendar(el);
    if (inst) instances.set(el, inst);
  });
})();
