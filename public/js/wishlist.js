(() => {
  const items = [...document.querySelectorAll(".wishlist-item")];
  const emptyState = document.getElementById("wishlistEmpty");
  const count = document.getElementById("wishlistCount");

  const refreshWishlist = () => {
    const saved = new Set(JSON.parse(localStorage.getItem("staypoint-favorites") || "[]"));
    let visible = 0;
    items.forEach((item) => {
      const isSaved = saved.has(item.dataset.listingId);
      item.hidden = !isSaved;
      if (isSaved) visible += 1;
    });
    count.textContent = visible;
    emptyState.hidden = visible !== 0;
  };

  window.addEventListener("staypoint:wishlist-change", refreshWishlist);
  refreshWishlist();
})();
