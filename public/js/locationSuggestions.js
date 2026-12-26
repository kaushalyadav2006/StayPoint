(() => {
  const COUNTRY_CODES = (
    "IN,US,GB,ID,FR,IT,CH,JP,AE,CA,TH,GR,ES,AU,DE,PT,AT,NL,TR,MV,LK,NP,VN,MY,SG,KR,NZ,MX,BR,ZA,MA,EG,NO,SE,IS," +
    "AD,AF,AG,AI,AL,AM,AO,AQ,AR,AS,AW,AX,AZ,BA,BB,BD,BE,BF,BG,BH,BI,BJ,BL,BM,BN,BO,BQ,BS,BT,BV,BW,BY,BZ,CC,CD," +
    "CF,CG,CI,CK,CL,CM,CN,CO,CR,CU,CV,CW,CX,CY,CZ,DJ,DK,DM,DO,DZ,EC,EE,EH,ER,ET,FI,FJ,FK,FM,FO,GA,GD,GE,GF,GG," +
    "GH,GI,GL,GM,GN,GP,GQ,GS,GT,GU,GW,GY,HK,HM,HN,HR,HT,HU,IE,IL,IM,IO,IQ,IR,JE,JM,JO,KE,KG,KH,KI,KM,KN,KP,KW," +
    "KY,KZ,LA,LB,LC,LI,LR,LS,LT,LU,LV,LY,MC,MD,ME,MF,MG,MH,MK,ML,MM,MN,MO,MP,MQ,MR,MS,MT,MU,MW,MZ,NA,NC,NE,NF," +
    "NG,NI,NR,NU,OM,PA,PE,PF,PG,PH,PK,PL,PM,PN,PR,PS,PW,PY,QA,RE,RO,RS,RU,RW,SA,SB,SC,SD,SH,SI,SJ,SK,SL,SM,SN," +
    "SO,SR,SS,ST,SV,SX,SY,SZ,TC,TD,TF,TG,TJ,TK,TL,TM,TN,TO,TT,TV,TW,TZ,UA,UG,UM,UY,UZ,VA,VC,VE,VG,VI,VU,WF,WS,YE,YT,ZM,ZW"
  ).split(",");

  const FALLBACK_COUNTRY_NAMES = {
    IN: "India",
    US: "United States",
    GB: "United Kingdom",
    ID: "Indonesia",
    FR: "France",
    IT: "Italy",
    CH: "Switzerland",
    JP: "Japan",
    AE: "United Arab Emirates",
    CA: "Canada",
    TH: "Thailand",
    GR: "Greece",
    ES: "Spain",
    AU: "Australia",
    DE: "Germany",
    PT: "Portugal",
    AT: "Austria",
    NL: "Netherlands",
    TR: "Türkiye",
    MV: "Maldives",
    LK: "Sri Lanka",
    NP: "Nepal",
    VN: "Vietnam",
    MY: "Malaysia",
    SG: "Singapore",
    KR: "South Korea",
    NZ: "New Zealand",
    MX: "Mexico",
    BR: "Brazil",
    ZA: "South Africa",
    MA: "Morocco",
    EG: "Egypt",
    NO: "Norway",
    SE: "Sweden",
    IS: "Iceland",
  };

  const COUNTRY_ALIASES = {
    IN: ["bharat"],
    US: ["usa", "us", "america", "u.s", "united states of america"],
    GB: ["uk", "u.k", "britain", "great britain", "england", "scotland"],
    AE: ["uae", "dubai", "emirates"],
    NL: ["holland"],
    CH: ["swiss"],
    KR: ["korea", "south korea"],
    TR: ["turkey"],
  };

  const STARTER_LOCATIONS = [
    { value: "Jaipur, Rajasthan", subtitle: "Rajasthan, India", country: "India", countryCode: "IN" },
    { value: "Goa", subtitle: "India", country: "India", countryCode: "IN" },
    { value: "Udaipur, Rajasthan", subtitle: "Rajasthan, India", country: "India", countryCode: "IN" },
    { value: "Manali, Himachal Pradesh", subtitle: "Himachal Pradesh, India", country: "India", countryCode: "IN" },
    { value: "Indore, Madhya Pradesh", subtitle: "Madhya Pradesh, India", country: "India", countryCode: "IN" },
    { value: "Rishikesh, Uttarakhand", subtitle: "Uttarakhand, India", country: "India", countryCode: "IN" },
    { value: "Mumbai, Maharashtra", subtitle: "Maharashtra, India", country: "India", countryCode: "IN" },
    { value: "Bengaluru, Karnataka", subtitle: "Karnataka, India", country: "India", countryCode: "IN" },
    { value: "Aspen, Colorado", subtitle: "Colorado, United States", country: "United States", countryCode: "US" },
    { value: "New York, New York", subtitle: "New York, United States", country: "United States", countryCode: "US" },
    { value: "London, England", subtitle: "United Kingdom", country: "United Kingdom", countryCode: "GB" },
    { value: "Paris, Île-de-France", subtitle: "France", country: "France", countryCode: "FR" },
    { value: "Ubud, Bali", subtitle: "Bali, Indonesia", country: "Indonesia", countryCode: "ID" },
    { value: "Zermatt, Valais", subtitle: "Valais, Switzerland", country: "Switzerland", countryCode: "CH" },
    { value: "Tokyo", subtitle: "Japan", country: "Japan", countryCode: "JP" },
    { value: "Dubai", subtitle: "United Arab Emirates", country: "United Arab Emirates", countryCode: "AE" },
  ];

  const locationInput = document.getElementById("location");
  const countryInput = document.getElementById("country");
  const locationMenu = document.getElementById("locationSuggestions");
  const countryMenu = document.getElementById("countrySuggestions");
  const liveStatus = document.getElementById("suggestLiveStatus");

  if (!locationInput && !countryInput) return;

  const displayNames =
    typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
      ? new Intl.DisplayNames(["en"], { type: "region" })
      : null;

  const COUNTRIES = (() => {
    const unique = new Map();
    COUNTRY_CODES.forEach((code, priority) => {
      let name = FALLBACK_COUNTRY_NAMES[code] || "";
      if (displayNames) {
        try {
          const resolved = displayNames.of(code);
          if (resolved && resolved !== code) name = resolved;
        } catch (err) {
          // Ignore unsupported region code and rely on fallback dictionary.
        }
      }
      if (!name || unique.has(name.toLowerCase())) return;
      unique.set(name.toLowerCase(), {
        code,
        name,
        lower: name.toLowerCase(),
        aliases: COUNTRY_ALIASES[code] || [],
        priority,
      });
    });
    return [...unique.values()];
  })();

  const COUNTRY_BY_NAME = new Map(COUNTRIES.map((item) => [item.lower, item]));

  let selectedCountryCode = resolveCountryCode(countryInput?.value || "");
  let wasCountryAutoFilled = false;
  let liveTimer = null;

  function resolveCountryCode(rawName) {
    const normalized = (rawName || "").trim().toLowerCase();
    if (!normalized) return "";
    if (/^[a-z]{2}$/.test(normalized)) {
      const upper = normalized.toUpperCase();
      if (COUNTRIES.some((c) => c.code === upper)) return upper;
    }
    const exact = COUNTRY_BY_NAME.get(normalized);
    if (exact) return exact.code;
    const aliasMatch = COUNTRIES.find((c) => c.aliases.includes(normalized));
    return aliasMatch ? aliasMatch.code : "";
  }

  window.staypointResolveCountryCode = resolveCountryCode;

  function announce(message) {
    if (!liveStatus) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      liveStatus.textContent = message;
    }, 220);
  }

  function appendHighlightedText(container, text, query) {
    const cleanText = String(text || "");
    const cleanQuery = (query || "").trim();
    if (!cleanQuery) {
      container.appendChild(document.createTextNode(cleanText));
      return;
    }
    const idx = cleanText.toLowerCase().indexOf(cleanQuery.toLowerCase());
    if (idx === -1) {
      container.appendChild(document.createTextNode(cleanText));
      return;
    }
    if (idx > 0) {
      container.appendChild(document.createTextNode(cleanText.slice(0, idx)));
    }
    const mark = document.createElement("mark");
    mark.textContent = cleanText.slice(idx, idx + cleanQuery.length);
    container.appendChild(mark);
    if (idx + cleanQuery.length < cleanText.length) {
      container.appendChild(document.createTextNode(cleanText.slice(idx + cleanQuery.length)));
    }
  }

  function matchCountries(rawQuery) {
    const q = (rawQuery || "").trim().toLowerCase();
    if (!q) {
      return COUNTRIES.slice(0, 7).map((c) => ({
        value: c.name,
        label: c.name,
        subtitle: c.code,
        country: c.name,
        countryCode: c.code,
      }));
    }

    const scored = [];
    COUNTRIES.forEach((c) => {
      let rank = -1;
      if (c.lower === q) {
        rank = 0;
      } else if (c.lower.startsWith(q)) {
        rank = 1;
      } else if (c.lower.split(/[\s-]+/).some((part) => part.startsWith(q))) {
        rank = 2;
      } else if (c.aliases.some((alias) => alias.startsWith(q))) {
        rank = 3;
      } else if (c.lower.includes(q) || c.aliases.some((alias) => alias.includes(q))) {
        rank = 4;
      }

      if (rank >= 0) {
        scored.push({ item: c, rank });
      }
    });

    scored.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.item.lower.length !== b.item.lower.length) {
        return a.item.lower.length - b.item.lower.length;
      }
      return a.item.name.localeCompare(b.item.name);
    });

    return scored.slice(0, 7).map(({ item }) => ({
      value: item.name,
      label: item.name,
      subtitle: item.code,
      country: item.name,
      countryCode: item.code,
    }));
  }

  function matchStarterLocations(rawQuery, countryFilterName, countryFilterCode) {
    const q = (rawQuery || "").trim().toLowerCase();
    const cName = (countryFilterName || "").trim().toLowerCase();
    return STARTER_LOCATIONS.filter((item) => {
      const countryOk =
        !cName ||
        item.country.toLowerCase() === cName ||
        (countryFilterCode && item.countryCode === countryFilterCode);
      if (!countryOk) return false;
      if (!q) return true;
      return item.value.toLowerCase().includes(q);
    })
      .sort((a, b) => {
        if (!q) return 0;
        const aStarts = a.value.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.value.toLowerCase().startsWith(q) ? 0 : 1;
        return aStarts - bStarts;
      })
      .slice(0, 6);
  }

  function createAutocomplete({ input, menu, iconClass, fetchItems, onSelect, emptyText }) {
    if (!input || !menu) return null;

    let items = [];
    let activeIndex = -1;
    let debounceTimer = null;
    let activeController = null;
    let requestSeq = 0;

    function positionMenu() {
      const rect = input.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      menu.dataset.placement = spaceBelow < 190 && spaceAbove > spaceBelow ? "top" : "bottom";
    }

    function setActive(nextIndex) {
      const options = [...menu.querySelectorAll('[role="option"]')];
      activeIndex = nextIndex;
      options.forEach((opt, idx) => {
        const isCurrent = idx === activeIndex;
        opt.setAttribute("aria-selected", isCurrent ? "true" : "false");
        if (isCurrent) {
          input.setAttribute("aria-activedescendant", opt.id);
          opt.scrollIntoView({ block: "nearest" });
        }
      });
      if (activeIndex < 0) {
        input.removeAttribute("aria-activedescendant");
      }
    }

    function closeMenu() {
      requestSeq += 1;
      clearTimeout(debounceTimer);
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
      menu.hidden = true;
      menu.innerHTML = "";
      items = [];
      activeIndex = -1;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    function selectItem(item) {
      if (!item) return;
      input.value = item.value;
      if (typeof input.setCustomValidity === "function") {
        input.setCustomValidity("");
      }
      closeMenu();
      onSelect?.(item);
      input.dispatchEvent(
        new CustomEvent("staypoint:suggest-select", {
          bubbles: true,
          detail: item,
        }),
      );
      input.dataset.suppressSuggest = "1";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function renderMenu(nextItems, query) {
      items = nextItems;
      activeIndex = -1;
      menu.innerHTML = "";

      if (!items.length) {
        if (!query.trim()) {
          closeMenu();
          return;
        }
        const emptyRow = document.createElement("li");
        emptyRow.className = "suggest-empty";
        emptyRow.setAttribute("role", "presentation");
        emptyRow.textContent = emptyText;
        menu.appendChild(emptyRow);
        positionMenu();
        menu.hidden = false;
        input.setAttribute("aria-expanded", "true");
        announce(emptyText);
        return;
      }

      items.forEach((item, idx) => {
        const option = document.createElement("li");
        option.id = `${menu.id}-opt-${idx}`;
        option.className = "suggest-option";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");

        const icon = document.createElement("span");
        icon.className = "suggest-option-icon";
        icon.setAttribute("aria-hidden", "true");
        const iconTag = document.createElement("i");
        iconTag.className = iconClass;
        icon.appendChild(iconTag);

        const copy = document.createElement("span");
        copy.className = "suggest-option-copy";

        const title = document.createElement("strong");
        title.className = "suggest-option-title";
        appendHighlightedText(title, item.label || item.value, query);
        copy.appendChild(title);

        if (item.subtitle) {
          const sub = document.createElement("small");
          sub.className = "suggest-option-sub";
          sub.textContent = item.subtitle;
          copy.appendChild(sub);
        }

        option.appendChild(icon);
        option.appendChild(copy);

        // Keep input focus intact while still allowing assistive click activation.
        option.addEventListener("pointerdown", (event) => {
          event.preventDefault();
        });
        option.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        option.addEventListener("click", () => {
          selectItem(item);
        });

        menu.appendChild(option);
      });

      positionMenu();
      menu.hidden = false;
      input.setAttribute("aria-expanded", "true");
      announce(`${items.length} ${items.length === 1 ? "suggestion" : "suggestions"} available.`);
    }

    async function triggerSearch({ immediate = false } = {}) {
      const searchSeq = ++requestSeq;
      clearTimeout(debounceTimer);
      const query = input.value;

      if (immediate) {
        const quick = await fetchItems(query, { quickOnly: true });
        if (searchSeq === requestSeq && document.activeElement === input) {
          renderMenu(quick, query);
        }
        return;
      }

      const quick = await fetchItems(query, { quickOnly: true });
      if (searchSeq === requestSeq && document.activeElement === input && quick.length) {
        renderMenu(quick, query);
      }

      debounceTimer = setTimeout(async () => {
        if (searchSeq !== requestSeq) return;
        if (activeController) activeController.abort();
        activeController = new AbortController();
        try {
          const fresh = await fetchItems(query, {
            quickOnly: false,
            signal: activeController.signal,
          });
          if (searchSeq === requestSeq && document.activeElement === input) {
            renderMenu(fresh, input.value);
          }
        } catch (err) {
          if (
            err?.name !== "AbortError" &&
            searchSeq === requestSeq &&
            document.activeElement === input &&
            !quick.length
          ) {
            closeMenu();
          }
        }
      }, 180);
    }

    input.addEventListener("focus", () => {
      triggerSearch({ immediate: true });
    });

    input.addEventListener("input", () => {
      if (input.dataset.suppressSuggest === "1") {
        delete input.dataset.suppressSuggest;
        return;
      }
      triggerSearch({ immediate: false });
    });

    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      const isOpen = !menu.hidden;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (!isOpen) {
          triggerSearch({ immediate: true });
          return;
        }
        if (items.length) {
          const next = activeIndex < items.length - 1 ? activeIndex + 1 : 0;
          setActive(next);
        }
      } else if (event.key === "ArrowUp") {
        if (!isOpen || !items.length) return;
        event.preventDefault();
        const prev = activeIndex > 0 ? activeIndex - 1 : items.length - 1;
        setActive(prev);
      } else if (event.key === "Enter") {
        if (isOpen && activeIndex >= 0 && items[activeIndex]) {
          event.preventDefault();
          selectItem(items[activeIndex]);
        }
      } else if (event.key === "Escape") {
        if (isOpen) {
          event.stopPropagation();
          closeMenu();
        }
      } else if (event.key === "Tab") {
        closeMenu();
      }
    });

    input.addEventListener("blur", () => {
      setTimeout(() => {
        if (document.activeElement !== input) {
          closeMenu();
        }
      }, 120);
    });

    return { closeMenu, triggerSearch };
  }

  createAutocomplete({
    input: countryInput,
    menu: countryMenu,
    iconClass: "fa-solid fa-earth-asia",
    emptyText: "No matching country found. You can still type it manually.",
    fetchItems: async (query) => matchCountries(query),
    onSelect: (item) => {
      selectedCountryCode = item.countryCode || resolveCountryCode(item.value);
      wasCountryAutoFilled = false;
    },
  });

  countryInput?.addEventListener("input", (event) => {
    if (event.isTrusted) {
      wasCountryAutoFilled = false;
    }
    selectedCountryCode = resolveCountryCode(countryInput.value);
  });

  const remoteCache = new Map();

  createAutocomplete({
    input: locationInput,
    menu: locationMenu,
    iconClass: "fa-solid fa-location-dot",
    emptyText: "No matching place suggestions. Try adding city and state.",
    fetchItems: async (query, { quickOnly, signal } = {}) => {
      const trimmed = (query || "").trim();
      const countryText = (countryInput?.value || "").trim();
      const code = selectedCountryCode || resolveCountryCode(countryText);
      const localMatches = matchStarterLocations(trimmed, countryText, code);

      if (quickOnly || trimmed.length < 2) {
        return localMatches;
      }

      const mapEl = document.getElementById("editLocationMap");
      const rawCenterLng = Number(mapEl?.dataset?.centerLng ?? mapEl?.dataset?.lng);
      const rawCenterLat = Number(mapEl?.dataset?.centerLat ?? mapEl?.dataset?.lat);
      const hasProximity =
        Number.isFinite(rawCenterLng) &&
        Number.isFinite(rawCenterLat) &&
        rawCenterLng >= -180 &&
        rawCenterLng <= 180 &&
        rawCenterLat >= -90 &&
        rawCenterLat <= 90;
      const proxParam = hasProximity
        ? `${rawCenterLng.toFixed(6)},${rawCenterLat.toFixed(6)}`
        : "";
      const proxCache = hasProximity
        ? `${rawCenterLng.toFixed(2)},${rawCenterLat.toFixed(2)}`
        : "";

      const cacheKey = `${trimmed.toLowerCase()}|${countryText.toLowerCase()}|${code}|${proxCache}`;
      if (remoteCache.has(cacheKey)) {
        return remoteCache.get(cacheKey);
      }

      const params = new URLSearchParams({ q: trimmed });
      if (countryText) params.set("country", countryText);
      if (code) params.set("countryCode", code);
      if (proxParam) params.set("proximity", proxParam);

      const res = await fetch(`/listings/suggestions?${params.toString()}`, {
        headers: { Accept: "application/json" },
        signal,
      });
      if (!res.ok) {
        return localMatches;
      }

      const payload = await res.json();
      const suggestions = Array.isArray(payload?.suggestions) ? payload.suggestions : [];
      const merged = suggestions.length ? suggestions : localMatches;
      if (remoteCache.size >= 80) remoteCache.clear();
      remoteCache.set(cacheKey, merged);
      return merged;
    },
    onSelect: (item) => {
      if (!countryInput || !item.country) return;
      const currentCountry = countryInput.value.trim();
      if (!currentCountry || wasCountryAutoFilled) {
        countryInput.value = item.country;
        selectedCountryCode = item.countryCode || resolveCountryCode(item.country);
        wasCountryAutoFilled = true;
        countryInput.dataset.suppressSuggest = "1";
        countryInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    },
  });
})();
