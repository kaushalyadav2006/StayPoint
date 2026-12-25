(() => {
  const root = document.documentElement;
  const toggle = document.getElementById("themeToggle");
  const savedTheme = localStorage.getItem("staypoint-theme");
  if (savedTheme === "dark") {
    root.classList.add("dark-mode");
    root.dataset.bsTheme = "dark";
  } else {
    root.dataset.bsTheme = "light";
  }
  if (!toggle) return;
  const syncToggle = () => {
    const isDark = root.classList.contains("dark-mode");
    root.dataset.bsTheme = isDark ? "dark" : "light";
    toggle.setAttribute("aria-pressed", String(isDark));
    toggle.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
    toggle.querySelector("i").className = isDark ? "fa-solid fa-sun" : "fa-solid fa-moon";
    toggle.querySelector(".theme-toggle-label").textContent = isDark ? "Light mode" : "Dark mode";
  };
  syncToggle();
  toggle.addEventListener("click", () => {
    root.classList.toggle("dark-mode");
    localStorage.setItem("staypoint-theme", root.classList.contains("dark-mode") ? "dark" : "light");
    syncToggle();
  });
})();
