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
  // Hydrate "Recently viewed" 140px square rail strictly from real DB listings matched with localStorage IDs
  const recentSection = document.getElementById("mobileRecentlyViewedSection");
  const recentTrack = document.getElementById("mobileRecentlyViewedTrack");
  const catalogScript = document.getElementById("mobileListingsCatalogJson");

  if (recentSection && recentTrack && catalogScript) {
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

    if (matched.length > 0) {
      recentTrack.innerHTML = "";
      matched.forEach((item) => {
        const card = document.createElement("article");
        card.className = "m-recent-card";

        const media = document.createElement("div");
        media.className = "m-recent-media";

        const img = document.createElement("img");
        img.src = item.image || "";
        img.alt = item.title || "Stay";
        img.loading = "lazy";
        media.appendChild(img);

        const heartBtn = document.createElement("button");
        heartBtn.type = "button";
        heartBtn.className = "favorite-btn m-card-heart";
        heartBtn.dataset.listingId = item.id;
        heartBtn.setAttribute("aria-label", `Save ${item.title || "stay"}`);
        heartBtn.innerHTML = '<i class="fa-regular fa-heart" aria-hidden="true"></i>';
        media.appendChild(heartBtn);

        const title = document.createElement("h3");
        const link = document.createElement("a");
        link.href = item.href || `/listings/${item.id}`;
        link.textContent = item.title || "";
        title.appendChild(link);

        const cat = document.createElement("p");
        cat.className = "m-recent-cat";
        cat.textContent = item.category || "Stay";

        card.append(media, title, cat);
        recentTrack.appendChild(card);
      });
      recentSection.hidden = false;
    } else {
      recentSection.hidden = true;
    }
  }

  // Mobile full-screen search modal (< 768px)
  const triggerBtn = document.getElementById("mobileSearchTrigger");
  const modal = document.getElementById("mobileFullSearchModal");
  const closeBtn = document.getElementById("mobileSearchCloseBtn");
  const mobileWhere = document.getElementById("mobileWhereInput");

  if (triggerBtn && modal) {
    const setModalOpen = (open) => {
      modal.hidden = !open;
      triggerBtn.setAttribute("aria-expanded", String(open));
      document.documentElement.classList.toggle("m-modal-open", open);
      if (open) {
        mobileWhere?.focus();
      } else {
        triggerBtn.focus();
      }
    };

    triggerBtn.addEventListener("click", () => setModalOpen(true));
    closeBtn?.addEventListener("click", () => setModalOpen(false));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !modal.hidden) {
        setModalOpen(false);
      }
    });
  }

  // Sync mobile sideways category chips with existing category filters
  document.getElementById("mobileCategoryChips")?.addEventListener("click", (event) => {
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

  // Sync mobile header theme button with global #themeToggle
  const mobileThemeBtn = document.querySelector("[data-mobile-theme-trigger]");
  const globalThemeBtn = document.getElementById("themeToggle");
  if (mobileThemeBtn && globalThemeBtn) {
    const syncMobileThemeIcon = () => {
      const isDark = document.documentElement.classList.contains("dark-mode");
      const icon = mobileThemeBtn.querySelector("i");
      if (icon) icon.className = isDark ? "fa-solid fa-sun" : "fa-solid fa-moon";
      mobileThemeBtn.setAttribute(
        "aria-label",
        isDark ? "Switch to light mode" : "Switch to dark mode",
      );
    };
    syncMobileThemeIcon();
    mobileThemeBtn.addEventListener("click", () => {
      globalThemeBtn.click();
      setTimeout(syncMobileThemeIcon, 0);
    });
    globalThemeBtn.addEventListener("click", () => {
      setTimeout(syncMobileThemeIcon, 0);
    });
  }
};

window.clearDeletedAccountFavorites();
window.recordRecentlyViewedListing();
window.initMobileHome();
window.initListingFavorites();
window.initCardGalleries();
