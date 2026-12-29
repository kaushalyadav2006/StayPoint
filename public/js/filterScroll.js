const filters = document.getElementById("filters");
const leftBtn = document.getElementById("scrollLeft");
const rightBtn = document.getElementById("scrollRight");
const countrySelect = document.getElementById("countryFilter");
const sortSelect = document.getElementById("listingSort");
const mobileCountrySelect = document.getElementById("mobileCountryFilter");
const mobileFilterMenuWrap = document.getElementById("mobileFilterMenuWrap");
const mobileFilterBtn = document.getElementById("mobileFilterBtn");
const mobileFilterModal = document.getElementById("mobileFilterModal");
const mobileFilterCloseBtn = document.getElementById("mobileFilterCloseBtn");
const mobileFilterResetBtn = document.getElementById("mobileFilterResetBtn");
const mobileFilterApplyBtn = document.getElementById("mobileFilterApplyBtn");
const mobileSortButtons = Array.from(document.querySelectorAll("[data-mobile-sort]"));

// Horizontal scroll buttons
let updateScrollButtons = () => {};

if (filters && leftBtn && rightBtn) {
  const step = 240;

  updateScrollButtons = () => {
    const maxScrollLeft = filters.scrollWidth - filters.clientWidth;
    const hasOverflow = maxScrollLeft > 2;

    leftBtn.hidden = !hasOverflow;
    rightBtn.hidden = !hasOverflow;
    filters.classList.toggle("no-overflow", !hasOverflow);

    if (!hasOverflow) return;
    leftBtn.disabled = filters.scrollLeft <= 0;
    rightBtn.disabled = filters.scrollLeft >= maxScrollLeft - 2;
  };

  leftBtn.addEventListener("click", () => {
    filters.scrollBy({
      left: -step,
      behavior: "smooth",
    });

    setTimeout(updateScrollButtons, 300);
  });

  rightBtn.addEventListener("click", () => {
    filters.scrollBy({
      left: step,
      behavior: "smooth",
    });

    setTimeout(updateScrollButtons, 300);
  });

  filters.addEventListener("scroll", updateScrollButtons);
  window.addEventListener("resize", updateScrollButtons);
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(updateScrollButtons).observe(filters);
  }

  updateScrollButtons();
}

// Filter, country, and sort changes update the results area smoothly without requiring a full page reload.
let latestFilterRequest = 0;

const syncClearFilter = (category, searchQuery = "", country = "", guests = "") => {
  const toolbar = document.querySelector(".filters-toolbar");
  const filtersScrollWrap = toolbar?.querySelector(".filters-scroll-wrap");
  if (!toolbar || !filtersScrollWrap) return;

  const existingClearButton = toolbar.querySelector("#clearFilter");
  if (!category && !searchQuery && !country && !guests) {
    existingClearButton?.remove();
    updateScrollButtons();
    return;
  }

  if (!existingClearButton) {
    const clearButton = document.createElement("a");
    clearButton.href = "/listings";
    clearButton.className = "list-all-filter";
    clearButton.id = "clearFilter";
    clearButton.innerHTML = '<i class="fa-solid fa-grip" aria-hidden="true"></i><span>List All</span>';
    toolbar.insertBefore(clearButton, filtersScrollWrap);
  }
  updateScrollButtons();
};

const getCurrentParams = () => {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") || "",
    category: params.get("category") || "",
    country: countrySelect?.value || params.get("country") || "",
    sort: sortSelect?.value || params.get("sort") || "featured",
    guests: params.get("guests") || "",
    checkIn: params.get("checkIn") || "",
    checkOut: params.get("checkOut") || "",
    startTime: params.get("startTime") || "",
    endTime: params.get("endTime") || "",
    startAt: params.get("startAt") || "",
    endAt: params.get("endAt") || "",
  };
};

const buildQueryString = ({
  q,
  category,
  country,
  sort,
  guests,
  checkIn,
  checkOut,
  startTime,
  endTime,
  startAt,
  endAt,
}) => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (category) params.set("category", category);
  if (country) params.set("country", country);
  if (sort && sort !== "featured") params.set("sort", sort);
  if (guests && Number(guests) > 0) params.set("guests", String(guests));
  if (startAt) params.set("startAt", startAt);
  if (endAt) params.set("endAt", endAt);
  if (checkIn) params.set("checkIn", checkIn);
  if (checkOut) params.set("checkOut", checkOut);
  if (startTime) params.set("startTime", startTime);
  if (endTime) params.set("endTime", endTime);
  const str = params.toString();
  return str ? `?${str}` : "";
};

const updateListings = async (nextState) => {
  const requestId = ++latestFilterRequest;
  const query = buildQueryString(nextState);
  const currentResultsEl = document.querySelector("#listingResults");
  currentResultsEl?.classList.add("is-loading");

  try {
    const response = await fetch(`/listings${query}`, { headers: { "X-Requested-With": "fetch" } });
    if (!response.ok) throw new Error("Could not load filtered listings");

    const html = await response.text();
    const nextDocument = new DOMParser().parseFromString(html, "text/html");
    const nextHeadingCopy = nextDocument.querySelector(".listing-heading-copy");
    const nextResultCount = nextDocument.querySelector(".result-count");
    const nextResults = nextDocument.querySelector("#listingResults");
    const nextEmptyState = nextDocument.querySelector("#emptyListingState");
    const currentHeadingCopy = document.querySelector(".listing-heading-copy");
    const currentResultCount = document.querySelector(".result-count");
    const currentResults = document.querySelector("#listingResults");
    const currentEmptyState = document.querySelector("#emptyListingState");

    if (requestId !== latestFilterRequest) return;
    if (!nextResults || !currentResults) {
      throw new Error("Listing sections missing");
    }

    if (nextHeadingCopy && currentHeadingCopy) currentHeadingCopy.replaceWith(nextHeadingCopy);
    if (nextResultCount && currentResultCount) currentResultCount.replaceWith(nextResultCount);
    if (nextEmptyState && currentEmptyState) currentEmptyState.replaceWith(nextEmptyState);
    if (nextEmptyState && !currentEmptyState) currentResults.before(nextEmptyState);
    if (!nextEmptyState && currentEmptyState) currentEmptyState.remove();
    currentResults.replaceWith(nextResults);

    if (countrySelect) countrySelect.value = nextState.country || "";
    if (mobileCountrySelect) mobileCountrySelect.value = nextState.country || "";
    if (sortSelect) {
      sortSelect.value = nextState.sort || "featured";
      window.syncFeaturedMenuState?.(sortSelect.value);
    }
    syncMobileSortState(nextState.sort || "featured");
    window.syncMobileFilterButtonDot?.();

    syncClearFilter(nextState.category, nextState.q, nextState.country, nextState.guests);
    history.pushState({}, "", `/listings${query}`);

    document.querySelectorAll(".filter").forEach((item) => {
      const itemCategory =
        item.dataset.category !== undefined
          ? item.dataset.category
          : item.querySelector("p")?.textContent.trim() || "";
      const isSelected =
        itemCategory === ""
          ? !nextState.category
          : Boolean(nextState.category && itemCategory === nextState.category);
      item.classList.toggle("active", isSelected);
      item.setAttribute("aria-pressed", String(isSelected));
    });

    document.querySelectorAll("[data-mobile-category]").forEach((chip) => {
      const chipCat = chip.getAttribute("data-mobile-category") || "";
      const isSelected = chipCat === "" ? !nextState.category : nextState.category === chipCat;
      chip.classList.toggle("is-active", isSelected);
      chip.setAttribute("aria-pressed", String(isSelected));
    });

    const nextMobileDivider = nextDocument.querySelector(".m-explore-divider-head");
    const currentMobileDivider = document.querySelector(".m-explore-divider-head");
    if (nextMobileDivider && currentMobileDivider) {
      currentMobileDivider.replaceWith(nextMobileDivider);
    }

    window.initListingFavorites?.();
    window.initCardGalleries?.();
    window.syncTaxDisplay?.();
  } finally {
    document.querySelector("#listingResults")?.classList.remove("is-loading");
  }
};

document.addEventListener("click", async (event) => {
  const filter = event.target.closest(".filter");
  const badgeFilter = event.target.closest(".listing-badge[data-filter-category]");
  const clearButton = event.target.closest("#clearFilter");
  if (!filter && !badgeFilter && !clearButton) return;

  if (badgeFilter && !badgeFilter.dataset.filterCategory) return;

  event.preventDefault();
  event.stopPropagation();

  const current = getCurrentParams();
  let nextState;

  if (clearButton) {
    nextState = {
      q: "",
      category: "",
      country: "",
      sort: current.sort,
      checkIn: current.checkIn,
      checkOut: current.checkOut,
      startTime: current.startTime,
      endTime: current.endTime,
      startAt: current.startAt,
      endAt: current.endAt,
    };
  } else {
    const clickedCategory =
      filter?.dataset.category !== undefined
        ? filter.dataset.category
        : filter?.querySelector("p")?.textContent.trim() ||
          badgeFilter?.dataset.filterCategory ||
          "";
    const toggledCategory =
      clickedCategory === "" || current.category === clickedCategory ? "" : clickedCategory;
    nextState = {
      ...current,
      category: toggledCategory,
    };
  }

  try {
    await updateListings(nextState);
  } catch {
    window.location.href = `/listings${buildQueryString(nextState)}#explore`;
  }
});

if (countrySelect) {
  countrySelect.addEventListener("change", async () => {
    const current = getCurrentParams();
    const nextState = { ...current, country: countrySelect.value };
    try {
      await updateListings(nextState);
    } catch {
      window.location.href = `/listings${buildQueryString(nextState)}#explore`;
    }
  });
}

if (mobileCountrySelect) {
  mobileCountrySelect.addEventListener("change", async () => {
    if (countrySelect) countrySelect.value = mobileCountrySelect.value;
    const current = getCurrentParams();
    const nextState = { ...current, country: mobileCountrySelect.value };
    try {
      await updateListings(nextState);
    } catch {
      window.location.href = `/listings${buildQueryString(nextState)}#explore`;
    }
  });
}

if (sortSelect) {
  sortSelect.addEventListener("change", async () => {
    const current = getCurrentParams();
    const nextState = { ...current, sort: sortSelect.value };
    try {
      await updateListings(nextState);
    } catch {
      window.location.href = `/listings${buildQueryString(nextState)}#explore`;
    }
  });
}

function syncMobileSortState(sortVal) {
  const normalized = ["featured", "price-asc", "price-desc", "top-rated", "recent", "popular"].includes(sortVal) ? sortVal : "featured";
  mobileSortButtons.forEach((btn) => {
    const active = btn.getAttribute("data-mobile-sort") === normalized;
    btn.classList.toggle("is-selected", active);
    btn.setAttribute("aria-checked", String(active));
  });
}

window.syncMobileFilterButtonDot = () => {
  if (!mobileFilterBtn) return;
  const hasCountry = Boolean(countrySelect?.value || mobileCountrySelect?.value);
  const hasSort = Boolean((sortSelect?.value || "featured") !== "featured");
  const desktopTax = document.getElementById("flexSwitchCheckDefault");
  const mobileTax = document.getElementById("mobileTaxToggle");
  const hasGst = Boolean(mobileTax?.checked || desktopTax?.checked);
  mobileFilterBtn.classList.toggle("is-filtered", hasCountry || hasSort || hasGst);
};

if (mobileFilterBtn && mobileFilterModal) {
  const openMobileFilter = () => {
    if (mobileCountrySelect && countrySelect) mobileCountrySelect.value = countrySelect.value || "";
    syncMobileSortState(sortSelect?.value || "featured");
    mobileFilterModal.hidden = false;
    mobileFilterBtn.setAttribute("aria-expanded", "true");
  };

  const closeMobileFilter = ({ restoreFocus = false } = {}) => {
    if (mobileFilterModal.hidden) return;
    mobileFilterModal.hidden = true;
    mobileFilterBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) mobileFilterBtn.focus();
  };

  mobileFilterBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (mobileFilterModal.hidden) openMobileFilter();
    else closeMobileFilter();
  });
  mobileFilterCloseBtn?.addEventListener("click", () => closeMobileFilter({ restoreFocus: true }));
  mobileFilterApplyBtn?.addEventListener("click", () => closeMobileFilter());
  document.addEventListener("click", (event) => {
    if (!mobileFilterModal.hidden && !mobileFilterMenuWrap?.contains(event.target)) {
      closeMobileFilter();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !mobileFilterModal.hidden) closeMobileFilter({ restoreFocus: true });
  });

  mobileSortButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSort = btn.getAttribute("data-mobile-sort") || "featured";
      syncMobileSortState(nextSort);
      if (sortSelect) {
        sortSelect.value = nextSort;
        window.syncFeaturedMenuState?.(nextSort);
        sortSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      window.syncMobileFilterButtonDot?.();
    });
  });

  mobileFilterResetBtn?.addEventListener("click", async () => {
    if (mobileCountrySelect) mobileCountrySelect.value = "";
    if (countrySelect) countrySelect.value = "";
    if (sortSelect) {
      sortSelect.value = "featured";
      window.syncFeaturedMenuState?.("featured");
    }
    syncMobileSortState("featured");
    const desktopTax = document.getElementById("flexSwitchCheckDefault");
    const mobileTax = document.getElementById("mobileTaxToggle");
    if (desktopTax && desktopTax.checked) {
      desktopTax.checked = false;
      desktopTax.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (mobileTax && mobileTax.checked) {
      mobileTax.checked = false;
      mobileTax.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const current = getCurrentParams();
    const nextState = { ...current, country: "", sort: "featured" };
    try {
      await updateListings(nextState);
    } catch {
      window.location.href = `/listings${buildQueryString(nextState)}#explore`;
    }
    closeMobileFilter();
  });

  syncMobileSortState(sortSelect?.value || "featured");
  window.syncMobileFilterButtonDot();
}

// Keyboard horizontal scrolling when filters container has focus
filters?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowRight") {
    filters.scrollBy({ left: 120, behavior: "smooth" });
  } else if (e.key === "ArrowLeft") {
    filters.scrollBy({ left: -120, behavior: "smooth" });
  }
});

// Featured sort + 18% GST popover menu
const featuredWrap = document.querySelector(".sort-menu-wrap");
const featuredMenuBtn = document.getElementById("featuredMenuBtn");
const featuredMenuPanel = document.getElementById("featuredMenuPanel");
const featuredMenuLabel = document.getElementById("featuredMenuLabel");
const featuredGstBadge = document.getElementById("featuredGstBadge");
const featuredTaxCheckbox = document.getElementById("flexSwitchCheckDefault");

const SORT_LABELS = {
  featured: "Sort: Featured",
  "price-asc": "Sort: Price: Low to High",
  "price-desc": "Sort: Price: High to Low",
  "top-rated": "Sort: Top Rated",
  recent: "Sort: Recently Added",
  popular: "Sort: Most Popular",
};

window.syncFeaturedMenuState = (sortVal) => {
  const normalized = SORT_LABELS[sortVal] ? sortVal : "featured";
  if (featuredMenuLabel) {
    featuredMenuLabel.textContent = SORT_LABELS[normalized];
  }
  featuredMenuPanel?.querySelectorAll("[data-sort-value]").forEach((optBtn) => {
    const active = optBtn.dataset.sortValue === normalized;
    optBtn.classList.toggle("is-selected", active);
    optBtn.setAttribute("aria-checked", String(active));
  });
};

const syncFeaturedGstBadge = () => {
  if (!featuredGstBadge || !featuredTaxCheckbox) return;
  featuredGstBadge.textContent = featuredTaxCheckbox.checked
    ? "Prices include GST"
    : "Prices exclude GST";
};

if (featuredMenuBtn && featuredMenuPanel) {
  const closeFeaturedMenu = ({ restoreFocus = false } = {}) => {
    if (featuredMenuPanel.hidden) return;
    featuredMenuPanel.hidden = true;
    featuredMenuBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) featuredMenuBtn.focus();
  };

  featuredMenuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const nextOpen = featuredMenuPanel.hidden;
    featuredMenuPanel.hidden = !nextOpen;
    featuredMenuBtn.setAttribute("aria-expanded", String(nextOpen));
  });

  featuredMenuPanel.querySelectorAll("[data-sort-value]").forEach((optBtn) => {
    optBtn.addEventListener("click", () => {
      const nextSort = optBtn.dataset.sortValue || "featured";
      if (sortSelect) {
        sortSelect.value = nextSort;
        window.syncFeaturedMenuState(nextSort);
        closeFeaturedMenu();
        sortSelect.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        closeFeaturedMenu();
      }
    });
  });

  document.addEventListener("click", (event) => {
    if (!featuredWrap?.contains(event.target)) {
      closeFeaturedMenu();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeFeaturedMenu({ restoreFocus: true });
    }
  });

  window.syncFeaturedMenuState(sortSelect?.value || "featured");
}

if (featuredTaxCheckbox) {
  featuredTaxCheckbox.addEventListener("change", syncFeaturedGstBadge);
  syncFeaturedGstBadge();
}
