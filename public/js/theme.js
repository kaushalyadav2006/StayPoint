(() => {
  const root = document.documentElement;
  const toggles = Array.from(new Set(document.querySelectorAll("[data-theme-toggle], #themeToggle")));
  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem("staypoint-theme");
  } catch {}
  if (savedTheme === "dark") {
    root.classList.add("dark-mode");
    root.dataset.bsTheme = "dark";
  } else {
    root.dataset.bsTheme = "light";
  }
  if (!toggles.length) return;
  const syncToggles = () => {
    const isDark = root.classList.contains("dark-mode");
    root.dataset.bsTheme = isDark ? "dark" : "light";
    toggles.forEach((toggle) => {
      toggle.setAttribute("aria-pressed", String(isDark));
      toggle.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      const icon = toggle.querySelector("i");
      if (icon) icon.className = isDark ? "fa-solid fa-sun" : "fa-solid fa-moon";
      const label = toggle.querySelector(".theme-toggle-label");
      if (label) label.textContent = isDark ? "Light mode" : "Dark mode";
      const sub = toggle.querySelector(".theme-toggle-sub");
      if (sub) sub.textContent = isDark ? "Using dark appearance" : "Using light appearance";
    });
  };
  syncToggles();
  toggles.forEach((toggle) => {
    toggle.addEventListener("click", () => {
      root.classList.toggle("dark-mode");
      try {
        localStorage.setItem("staypoint-theme", root.classList.contains("dark-mode") ? "dark" : "light");
      } catch {}
      syncToggles();
    });
  });
})();
