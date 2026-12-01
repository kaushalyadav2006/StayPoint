window.initListingFavorites = () => {
  const saved = new Set(JSON.parse(localStorage.getItem("staypoint-favorites") || "[]"));
  document.querySelectorAll(".favorite-btn").forEach((button) => {
    if (button.dataset.favoritesReady) return;
    button.dataset.favoritesReady = "true";
    const id = button.dataset.listingId;
    const icon = button.querySelector("i");
    const sync = () => { const isSaved = saved.has(id); button.classList.toggle("saved", isSaved); icon.className = isSaved ? "fa-solid fa-heart" : "fa-regular fa-heart"; button.setAttribute("aria-pressed", isSaved); };
    sync();
    button.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); saved.has(id) ? saved.delete(id) : saved.add(id); localStorage.setItem("staypoint-favorites", JSON.stringify([...saved])); sync(); window.dispatchEvent(new CustomEvent("staypoint:wishlist-change", { detail: { id, saved: saved.has(id) } })); });
  });
};

window.initListingFavorites();
