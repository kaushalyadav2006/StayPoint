
const taxSwitch = document.getElementById("flexSwitchCheckDefault");
const mobileTaxToggle = document.getElementById("mobileTaxToggle");
const desktopTaxBtn = document.getElementById("desktopTaxToggleBtn");
const mobileTaxBtn = document.getElementById("mobileTaxToggleBtn");

window.syncTaxDisplay = () => {
  const isEnabled = Boolean(taxSwitch?.checked ?? mobileTaxToggle?.checked ?? false);
  if (taxSwitch && taxSwitch.checked !== isEnabled) taxSwitch.checked = isEnabled;
  if (mobileTaxToggle && mobileTaxToggle.checked !== isEnabled) mobileTaxToggle.checked = isEnabled;
  [desktopTaxBtn, mobileTaxBtn].forEach((btn) => {
    if (!btn) return;
    btn.classList.toggle("is-selected", isEnabled);
    btn.setAttribute("aria-checked", String(isEnabled));
  });
  document.querySelectorAll(".listing-price").forEach((price) => {
    price.classList.toggle("tax-enabled", isEnabled);
  });
  window.syncMobileFilterButtonDot?.();
};

const setTaxEnabled = (nextEnabled) => {
  const enabled = Boolean(nextEnabled);
  if (mobileTaxToggle) mobileTaxToggle.checked = enabled;
  if (taxSwitch) {
    taxSwitch.checked = enabled;
    taxSwitch.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  window.syncTaxDisplay();
};

if (taxSwitch) {
  taxSwitch.addEventListener("change", () => {
    if (mobileTaxToggle) mobileTaxToggle.checked = taxSwitch.checked;
    window.syncTaxDisplay();
  });
}

if (mobileTaxToggle) {
  mobileTaxToggle.addEventListener("change", () => {
    setTaxEnabled(mobileTaxToggle.checked);
  });
}

desktopTaxBtn?.addEventListener("click", () => {
  const current = Boolean(taxSwitch?.checked ?? mobileTaxToggle?.checked ?? false);
  setTaxEnabled(!current);
});

mobileTaxBtn?.addEventListener("click", () => {
  const current = Boolean(mobileTaxToggle?.checked ?? taxSwitch?.checked ?? false);
  setTaxEnabled(!current);
});

if (taxSwitch || mobileTaxToggle || desktopTaxBtn || mobileTaxBtn) {
  window.syncTaxDisplay();
}
