window.initListingFavorites = () => {
  const saved = new Set(JSON.parse(localStorage.getItem("staypoint-favorites") || "[]"));
  document.querySelectorAll(".favorite-btn").forEach((button) => {
    if (button.dataset.favoritesReady) return;
    button.dataset.favoritesReady = "true";
    const id = button.dataset.listingId;
    const icon = button.querySelector("i");
    const sync = () => {
      const isSaved = saved.has(id);
      button.classList.toggle("saved", isSaved);
      icon.className = isSaved ? "fa-solid fa-heart" : "fa-regular fa-heart";
      button.setAttribute("aria-pressed", String(isSaved));
    };
    sync();
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      saved.has(id) ? saved.delete(id) : saved.add(id);
      localStorage.setItem("staypoint-favorites", JSON.stringify([...saved]));
      sync();
      button.classList.remove("heart-pop");
      void button.offsetWidth;
      button.classList.add("heart-pop");
      window.dispatchEvent(new CustomEvent("staypoint:wishlist-change", { detail: { id, saved: saved.has(id) } }));
    });
  });
};

window.initCardGalleries = () => {
  document.querySelectorAll(".listing-card").forEach((card) => {
    if (card.dataset.galleryReady) return;
    card.dataset.galleryReady = "true";

    const img = card.querySelector(".card-img-top[data-gallery]");
    if (!img) return;

    let images = [];
    try {
      images = JSON.parse(img.dataset.gallery || "[]");
    } catch {
      images = [];
    }
    if (images.length <= 1) return;

    const dots = [...card.querySelectorAll(".card-gallery-dot")];
    const buttons = card.querySelectorAll(".card-gallery-btn");

    const showIndex = (nextIndex) => {
      const normalized = (nextIndex + images.length) % images.length;
      img.dataset.index = String(normalized);
      img.src = images[normalized];
      const activeDot = Math.min(normalized, Math.max(dots.length - 1, 0));
      dots.forEach((dot, idx) => dot.classList.toggle("active", idx === activeDot));
    };

    buttons.forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const current = Number(img.dataset.index || 0);
        const dir = Number(btn.dataset.dir || 1);
        showIndex(current + dir);
      });
    });
  });
};

window.clearDeletedAccountFavorites = () => {
  try {
    const params = new URLSearchParams(window.location?.search || "");
    if (params.get("accountDeleted") === "1") {
      window.localStorage?.removeItem("staypoint-favorites");
      window.dispatchEvent(
        new CustomEvent("staypoint:wishlist-change", {
          detail: { id: null, saved: false, cleared: true },
        }),
      );
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
};

window.clearDeletedAccountFavorites();
window.initListingFavorites();
window.initCardGalleries();
