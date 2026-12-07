(() => {
  const toggle = document.querySelector(".password-toggle");
  const password = document.querySelector("#password");
  if (toggle && password) {
    toggle.addEventListener("click", () => {
      const visible = password.type === "text";
      password.type = visible ? "password" : "text";
      toggle.setAttribute("aria-label", visible ? "Show password" : "Hide password");
      toggle.querySelector("i").className = visible ? "fa-regular fa-eye" : "fa-regular fa-eye-slash";
    });
  }

  const signupEmailInput = document.querySelector('.auth-form input[name="email"]');
  if (signupEmailInput) {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const syncEmailValidity = () => {
      const val = signupEmailInput.value.trim();
      if (!val) {
        signupEmailInput.setCustomValidity("Please enter a valid email address (e.g. name@example.com).");
      } else if (!emailPattern.test(val)) {
        signupEmailInput.setCustomValidity("Please enter a valid email address (e.g. name@example.com).");
      } else {
        signupEmailInput.setCustomValidity("");
      }
    };
    signupEmailInput.addEventListener("input", syncEmailValidity);
    signupEmailInput.addEventListener("blur", () => {
      signupEmailInput.value = signupEmailInput.value.trim();
      syncEmailValidity();
    });
    signupEmailInput.closest("form")?.addEventListener("submit", syncEmailValidity, true);
  }
})();
