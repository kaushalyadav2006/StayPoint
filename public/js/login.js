(() => {
  const toggle = document.querySelector(".password-toggle");
  const password = document.querySelector("#password");
  if (!toggle || !password) return;
  toggle.addEventListener("click", () => {
    const visible = password.type === "text";
    password.type = visible ? "password" : "text";
    toggle.setAttribute("aria-label", visible ? "Show password" : "Hide password");
    toggle.querySelector("i").className = visible ? "fa-regular fa-eye" : "fa-regular fa-eye-slash";
  });
})();
