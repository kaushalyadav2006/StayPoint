document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".flash-message").forEach((message) => {
    window.setTimeout(() => {
      if (window.bootstrap?.Alert) {
        bootstrap.Alert.getOrCreateInstance(message).close();
      } else {
        message.remove();
      }
    }, 3000);
  });
});

window.showWishlistFlash = (saved) => {
  const stack = document.querySelector(".flash-stack");
  if (!stack) return;

  const message = document.createElement("div");
  message.className = "flash-message flash-wishlist alert show";
  message.setAttribute("role", "status");
  message.innerHTML = `
    <span class="flash-icon" aria-hidden="true"><i class="fa-solid fa-heart"></i></span>
    <span class="flash-copy"><strong>${saved ? "Wishlist" : "Wishlist updated"}</strong><span>${saved ? "Added to wishlist" : "Removed from wishlist"}</span></span>
    <button type="button" class="flash-close" aria-label="Dismiss wishlist message"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
  `;

  const remove = () => {
    message.classList.add("flash-message-hiding");
    window.setTimeout(() => message.remove(), 180);
  };

  message.querySelector(".flash-close").addEventListener("click", remove);
  stack.querySelectorAll(".flash-wishlist").forEach((oldMessage) => oldMessage.remove());
  stack.appendChild(message);
  window.setTimeout(remove, 3000);
};

window.addEventListener("staypoint:wishlist-change", (event) => {
  window.showWishlistFlash(event.detail?.saved === true);
});
