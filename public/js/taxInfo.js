
const taxSwitch = document.getElementById("flexSwitchCheckDefault");

window.syncTaxDisplay = () => {
  if (!taxSwitch) return;
  document.querySelectorAll(".listing-price").forEach((price) => {
    price.classList.toggle("tax-enabled", taxSwitch.checked);
  });
};

if (taxSwitch) {
  taxSwitch.addEventListener("change", window.syncTaxDisplay);
  window.syncTaxDisplay();
}
