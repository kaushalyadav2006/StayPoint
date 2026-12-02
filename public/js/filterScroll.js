const filters = document.getElementById("filters");
const leftBtn = document.getElementById("scrollLeft");
const rightBtn = document.getElementById("scrollRight");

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
      behavior: "smooth"
    });

    setTimeout(updateButtons, 300);
  });

  rightBtn.addEventListener("click", () => {
    filters.scrollBy({
      left: step,
      behavior: "smooth"
    });

    setTimeout(updateButtons, 300);
  });

  filters.addEventListener("scroll", updateButtons);
  window.addEventListener("resize", updateButtons);

  updateButtons();
}

// Filter changes update the results area and toolbar without requiring a full page reload.
let latestFilterRequest = 0;

const syncClearFilter = (category) => {
  const toolbar = document.querySelector(".filters-toolbar");
  const filtersScrollWrap = toolbar?.querySelector(".filters-scroll-wrap");
  if (!toolbar || !filtersScrollWrap) return;

  const existingClearButton = toolbar.querySelector("#clearFilter");
  if (!category) {
    existingClearButton?.remove();
    return;
  }

  if (!existingClearButton) {
    const clearButton = document.createElement("a");
    clearButton.href = "/listings";
    clearButton.className = "list-all-filter";
    clearButton.id = "clearFilter";
    clearButton.innerHTML = '<i class="fa-solid fa-grip"></i><span>List All</span>';
    toolbar.insertBefore(clearButton, filtersScrollWrap);
  }
};

const updateListings = async (category = "") => {
  const requestId = ++latestFilterRequest;
  const query = category ? `?category=${encodeURIComponent(category)}` : "";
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
  if (!nextHeading || !nextResults || !currentHeading || !currentResults) throw new Error("Listing sections missing");
  currentHeading.replaceWith(nextHeading);
  if (nextEmptyState && currentEmptyState) currentEmptyState.replaceWith(nextEmptyState);
  if (nextEmptyState && !currentEmptyState) currentResults.before(nextEmptyState);
  if (!nextEmptyState && currentEmptyState) currentEmptyState.remove();
  currentResults.replaceWith(nextResults);
  syncClearFilter(category);
  history.pushState({}, "", `/listings${query}`);
  document.querySelectorAll(".filter").forEach((item) => item.classList.toggle("active", item.querySelector("p")?.textContent.trim() === category));
  window.initListingFavorites?.();
};

document.addEventListener("click", async (event) => {
  const filter = event.target.closest(".filter");
  const clearButton = event.target.closest("#clearFilter");
  if (!filter && !clearButton) return;

  event.preventDefault();
  const category = filter?.querySelector("p")?.textContent.trim() || "";
  try {
    await updateListings(category);
  } catch {
    window.location.href = category ? `/listings?category=${encodeURIComponent(category)}#explore` : "/listings#explore";
  }
});

// Keyboard scrolling
document.addEventListener("keydown", (e) => {
  if (!filters) return;

  if (e.key === "ArrowRight") {
    filters.scrollBy({
      left: 120,
      behavior: "smooth"
    });
  }

  if (e.key === "ArrowLeft") {
    filters.scrollBy({
      left: -120,
      behavior: "smooth"
    });
  }
});
