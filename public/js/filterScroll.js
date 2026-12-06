const filters = document.getElementById("filters");
const leftBtn = document.getElementById("scrollLeft");
const rightBtn = document.getElementById("scrollRight");
const sortSelect = document.getElementById("listingSort");

// Horizontal scroll buttons
if (filters && leftBtn && rightBtn) {
  const step = 260;

  const updateButtons = () => {
    const maxScrollLeft = filters.scrollWidth - filters.clientWidth;

    leftBtn.disabled = filters.scrollLeft <= 0;
    rightBtn.disabled = filters.scrollLeft >= maxScrollLeft - 2;
  };

  leftBtn.addEventListener("click", () => {
    filters.scrollBy({
      left: -step,
      behavior: "smooth",
    });

    setTimeout(updateButtons, 300);
  });

  rightBtn.addEventListener("click", () => {
    filters.scrollBy({
      left: step,
      behavior: "smooth",
    });

    setTimeout(updateButtons, 300);
  });

  filters.addEventListener("scroll", updateButtons);
  window.addEventListener("resize", updateButtons);

  updateButtons();
}

// Filter and sort changes update the results area smoothly without requiring a full page reload.
let latestFilterRequest = 0;

const syncClearFilter = (category, searchQuery = "") => {
  const toolbar = document.querySelector(".filters-toolbar");
  const filtersScrollWrap = toolbar?.querySelector(".filters-scroll-wrap");
  if (!toolbar || !filtersScrollWrap) return;

  const existingClearButton = toolbar.querySelector("#clearFilter");
  if (!category && !searchQuery) {
    existingClearButton?.remove();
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
};

const getCurrentParams = () => {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") || "",
    category: params.get("category") || "",
    sort: sortSelect?.value || params.get("sort") || "featured",
  };
};

const buildQueryString = ({ q, category, sort }) => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (category) params.set("category", category);
  if (sort && sort !== "featured") params.set("sort", sort);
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
    const nextHeading = nextDocument.querySelector("#explore");
    const nextResults = nextDocument.querySelector("#listingResults");
    const nextEmptyState = nextDocument.querySelector("#emptyListingState");
    const currentHeading = document.querySelector("#explore");
    const currentResults = document.querySelector("#listingResults");
    const currentEmptyState = document.querySelector("#emptyListingState");

    if (requestId !== latestFilterRequest) return;
    if (!nextHeading || !nextResults || !currentHeading || !currentResults) {
      throw new Error("Listing sections missing");
    }

    currentHeading.replaceWith(nextHeading);
    if (nextEmptyState && currentEmptyState) currentEmptyState.replaceWith(nextEmptyState);
    if (nextEmptyState && !currentEmptyState) currentResults.before(nextEmptyState);
    if (!nextEmptyState && currentEmptyState) currentEmptyState.remove();
    currentResults.replaceWith(nextResults);

    syncClearFilter(nextState.category, nextState.q);
    history.pushState({}, "", `/listings${query}`);

    document.querySelectorAll(".filter").forEach((item) => {
      const itemCategory = item.dataset.category || item.querySelector("p")?.textContent.trim();
      const isSelected = Boolean(nextState.category && itemCategory === nextState.category);
      item.classList.toggle("active", isSelected);
      item.setAttribute("aria-pressed", String(isSelected));
    });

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
    nextState = { q: "", category: "", sort: current.sort };
  } else {
    const clickedCategory =
      filter?.dataset.category ||
      filter?.querySelector("p")?.textContent.trim() ||
      badgeFilter?.dataset.filterCategory ||
      "";
    const toggledCategory = current.category === clickedCategory ? "" : clickedCategory;
    nextState = { q: current.q, category: toggledCategory, sort: current.sort };
  }

  try {
    await updateListings(nextState);
  } catch {
    window.location.href = `/listings${buildQueryString(nextState)}#explore`;
  }
});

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

// Keyboard horizontal scrolling when filters container has focus
filters?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowRight") {
    filters.scrollBy({ left: 120, behavior: "smooth" });
  } else if (e.key === "ArrowLeft") {
    filters.scrollBy({ left: -120, behavior: "smooth" });
  }
});
