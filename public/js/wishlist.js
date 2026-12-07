(() => {
  const items = [...document.querySelectorAll(".wishlist-item")];
  const emptyState = document.getElementById("wishlistEmpty");
  const count = document.getElementById("wishlistCount");
  const countLabel = document.getElementById("wishlistCountLabel");

  const refreshWishlist = () => {
    const saved = new Set(JSON.parse(localStorage.getItem("staypoint-favorites") || "[]"));
    let visible = 0;
    items.forEach((item) => {
      const isSaved = saved.has(item.dataset.listingId);
      item.hidden = !isSaved;
      if (isSaved) visible += 1;
    });
    if (count) count.textContent = visible;
    if (countLabel) countLabel.textContent = visible === 1 ? "stay" : "stays";
    if (emptyState) emptyState.hidden = visible !== 0;
  };

  window.addEventListener("staypoint:wishlist-change", refreshWishlist);
  refreshWishlist();
})();
