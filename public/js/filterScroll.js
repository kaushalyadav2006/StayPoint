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

// Filter changes update only the results area, keeping the current scroll position stable.
const updateListings = async (category = "") => {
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

  if (!nextHeading || !nextResults || !currentHeading || !currentResults) throw new Error("Listing sections missing");
  currentHeading.replaceWith(nextHeading);
  if (nextEmptyState && currentEmptyState) currentEmptyState.replaceWith(nextEmptyState);
  if (nextEmptyState && !currentEmptyState) currentResults.before(nextEmptyState);
  if (!nextEmptyState && currentEmptyState) currentEmptyState.remove();
  currentResults.replaceWith(nextResults);
  history.pushState({}, "", `/listings${query}`);
  document.querySelectorAll(".filter").forEach((item) => item.classList.toggle("active", item.querySelector("p")?.textContent.trim() === category));
  window.initListingFavorites?.();
};

document.querySelectorAll(".filter").forEach((filter) => {
  filter.addEventListener("click", async function () {
    const category = this.querySelector("p").textContent.trim();
    try { await updateListings(category); } catch { window.location.href = `/listings?category=${encodeURIComponent(category)}#explore`; }
  });
});

// Clear filter
const clearBtn = document.getElementById("clearFilter");

if (clearBtn) {
  clearBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    e.preventDefault();
    try { await updateListings(); } catch { window.location.href = "/listings#explore"; }
  });
}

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
