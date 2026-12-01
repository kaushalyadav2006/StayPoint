
const taxSwitch = document.getElementById("flexSwitchCheckDefault");

if (taxSwitch) {
    const updatePrices = () => {
        document.querySelectorAll(".listing-price").forEach((price) => {
            price.classList.toggle("tax-enabled", taxSwitch.checked);
        });
    };

    taxSwitch.addEventListener("change", updatePrices);
    updatePrices();
}
