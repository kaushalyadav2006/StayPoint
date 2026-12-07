document.querySelectorAll("[data-requests-toggle]").forEach((button) => {
  button.addEventListener("click", () => {
    const targetId = button.dataset.requestsToggle;
    const panel = targetId ? document.getElementById(targetId) : null;
    if (!panel) return;
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    button.setAttribute("aria-expanded", willOpen ? "true" : "false");
    button.classList.toggle("is-active", willOpen);
  });
});

document.querySelectorAll("[data-price-toggle]").forEach((button) => {
  button.addEventListener("click", () => {
    const targetId = button.dataset.priceToggle;
    const form = targetId ? document.getElementById(targetId) : null;
    if (!form) return;
    const willOpen = form.hidden;
    form.hidden = !willOpen;
    button.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (willOpen) {
      form.querySelector("input[name='price']")?.focus();
    }
  });
});

if (window.location.hash && window.location.hash.startsWith("#requests-panel-")) {
  const activePanel = document.getElementById(window.location.hash.slice(1));
  if (activePanel) {
    activePanel.hidden = false;
    const toggleBtn = document.querySelector(
      `[data-requests-toggle="${activePanel.id}"]`,
    );
    toggleBtn?.setAttribute("aria-expanded", "true");
    toggleBtn?.classList.add("is-active");
    activePanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}
