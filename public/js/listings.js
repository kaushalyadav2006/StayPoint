window.initListingFavorites = () => {
  const saved = new Set(JSON.parse(localStorage.getItem("staypoint-favorites") || "[]"));
  document.querySelectorAll(".favorite-btn").forEach((button) => {
    if (button.dataset.favoritesReady) return;
    button.dataset.favoritesReady = "true";
    const id = button.dataset.listingId;
    const syncButton = (targetBtn) => {
      const targetIcon = targetBtn.querySelector("i");
      const isSaved = saved.has(id);
      targetBtn.classList.toggle("saved", isSaved);
      if (targetIcon) targetIcon.className = isSaved ? "fa-solid fa-heart" : "fa-regular fa-heart";
      targetBtn.setAttribute("aria-pressed", String(isSaved));
    };
    syncButton(button);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      saved.has(id) ? saved.delete(id) : saved.add(id);
      localStorage.setItem("staypoint-favorites", JSON.stringify([...saved]));
      document.querySelectorAll(".favorite-btn").forEach((btn) => {
        if (btn.dataset.listingId === id) syncButton(btn);
      });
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
      window.localStorage?.removeItem("staypoint-recently-viewed");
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

window.recordRecentlyViewedListing = () => {
  const showPage = document.querySelector("[data-recent-listing-id]");
  const viewedId = showPage?.getAttribute("data-recent-listing-id");
  if (!viewedId) return;
  try {
    const key = "staypoint-recently-viewed";
    const existing = JSON.parse(localStorage.getItem(key) || "[]");
    const list = Array.isArray(existing) ? existing.map(String) : [];
    const next = [viewedId, ...list.filter((id) => id !== viewedId)].slice(0, 10);
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Ignore storage restrictions.
  }
};

window.initMobileHome = () => {
  // Hydrate "Recently viewed" rails (mobile 140px square rail + desktop horizontal rail) strictly from real DB listings matched with localStorage IDs
  const recentSection = document.getElementById("mobileRecentlyViewedSection");
  const recentTrack = document.getElementById("mobileRecentlyViewedTrack");
  const desktopRecentSection = document.getElementById("desktopRecentlyViewedSection");
  const desktopRecentTrack = document.getElementById("desktopRecentlyViewedTrack");
  const desktopClearBtn = document.getElementById("desktopClearRecentBtn");
  const catalogScript = document.getElementById("mobileListingsCatalogJson");

  const buildRecentCard = (item, { cardClass, mediaClass, linkClass, heartClass, catClass }) => {
    const targetHref = item.href || `/listings/${item.id}`;
    const card = document.createElement("article");
    card.className = cardClass;

    const media = document.createElement("div");
    media.className = mediaClass;

    const imgLink = document.createElement("a");
    imgLink.className = linkClass;
    imgLink.href = targetHref;

    const img = document.createElement("img");
    img.src = item.image || "";
    img.alt = item.title || "Stay";
    img.loading = "lazy";
    imgLink.appendChild(img);
    media.appendChild(imgLink);

    const heartBtn = document.createElement("button");
    heartBtn.type = "button";
    heartBtn.className = `favorite-btn ${heartClass}`;
    heartBtn.dataset.listingId = item.id;
    heartBtn.setAttribute("aria-label", `Save ${item.title || "stay"}`);
    heartBtn.innerHTML = '<i class="fa-regular fa-heart" aria-hidden="true"></i>';
    media.appendChild(heartBtn);

    const title = document.createElement("h3");
    const link = document.createElement("a");
    link.href = targetHref;
    link.textContent = item.title || "";
    title.appendChild(link);

    const cat = document.createElement("p");
    cat.className = catClass;
    cat.textContent = item.category || "Stay";

    card.append(media, title, cat);
    return card;
  };

  if (catalogScript && (recentSection || desktopRecentSection)) {
    let catalog = [];
    let recentIds = [];
    try {
      catalog = JSON.parse(catalogScript.textContent || "[]");
      recentIds = JSON.parse(localStorage.getItem("staypoint-recently-viewed") || "[]");
    } catch {
      catalog = [];
      recentIds = [];
    }
    const byId = new Map(
      (Array.isArray(catalog) ? catalog : []).map((item) => [String(item.id), item]),
    );
    const matched = (Array.isArray(recentIds) ? recentIds : [])
      .map((id) => byId.get(String(id)))
      .filter(Boolean)
      .slice(0, 8);

    if (recentSection && recentTrack) {
      if (matched.length > 0) {
        recentTrack.innerHTML = "";
        matched.forEach((item) => {
          recentTrack.appendChild(
            buildRecentCard(item, {
              cardClass: "m-recent-card",
              mediaClass: "m-recent-media",
              linkClass: "m-recent-img-link",
              heartClass: "m-card-heart",
              catClass: "m-recent-cat",
            }),
          );
        });
        recentSection.hidden = false;
      } else {
        recentSection.hidden = true;
      }
    }

    if (desktopRecentSection && desktopRecentTrack) {
      if (matched.length > 0) {
        desktopRecentTrack.innerHTML = "";
        matched.forEach((item) => {
          desktopRecentTrack.appendChild(
            buildRecentCard(item, {
              cardClass: "d-recent-card",
              mediaClass: "d-recent-media",
              linkClass: "d-recent-img-link",
              heartClass: "d-recent-heart",
              catClass: "d-recent-cat",
            }),
          );
        });
        desktopRecentSection.hidden = false;
      } else {
        desktopRecentSection.hidden = true;
      }
    }

    if (desktopClearBtn && !desktopClearBtn.dataset.clearRecentReady) {
      desktopClearBtn.dataset.clearRecentReady = "true";
      desktopClearBtn.addEventListener("click", () => {
        try {
          localStorage.removeItem("staypoint-recently-viewed");
        } catch {
          // Ignore storage errors
        }
        if (recentTrack) recentTrack.innerHTML = "";
        if (desktopRecentTrack) desktopRecentTrack.innerHTML = "";
        if (recentSection) recentSection.hidden = true;
        if (desktopRecentSection) desktopRecentSection.hidden = true;
      });
    }
  }

  // Sync mobile sideways category chips with existing category filters
  const chipsEl = document.getElementById("mobileCategoryChips");
  if (chipsEl && !chipsEl.dataset.mobileChipsReady) {
    chipsEl.dataset.mobileChipsReady = "true";
    chipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mobile-category]");
    if (!chip) return;
    const cat = chip.getAttribute("data-mobile-category");
    if (cat === null) return;

    if (cat === "") {
      const clearBtn = document.getElementById("clearFilter");
      if (clearBtn) {
        clearBtn.click();
        return;
      }
      const activeDesktop = document.querySelector(".filter.active");
      if (activeDesktop) {
        activeDesktop.click();
      }
      return;
    }

    const desktopFilter = Array.from(document.querySelectorAll(".filter")).find(
      (btn) => (btn.dataset.category || btn.querySelector("p")?.textContent?.trim()) === cat,
    );
    if (desktopFilter) {
      desktopFilter.click();
    } else {
      window.location.href = `/listings?category=${encodeURIComponent(cat)}`;
    }
    });
  }
};

window.clearDeletedAccountFavorites();
window.recordRecentlyViewedListing();
window.initMobileHome();
window.initListingFavorites();
window.initCardGalleries();

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    window.initMobileHome();
    window.initListingFavorites();
  }
});
