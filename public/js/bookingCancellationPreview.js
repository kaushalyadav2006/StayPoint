(() => {
  const dialog = document.getElementById("cancelBookingPreview");
  const openButton = document.getElementById("openCancelBookingPreview");

  if (!dialog || !openButton || typeof dialog.showModal !== "function") return;

  const closeButtons = dialog.querySelectorAll("[data-close-cancel-preview]");
  const submitButton = dialog.querySelector('button[type="submit"]');

  openButton.addEventListener("click", () => dialog.showModal());
  closeButtons.forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.querySelector("form")?.addEventListener("submit", () => {
    if (!submitButton) return;
    submitButton.disabled = true;
    submitButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Cancelling...';
  });
})();
