
let taxSwitch = document.getElementById("flexSwitchCheckDefault");
if (!taxSwitch) {
    // The tax control only exists on the listings page.
} else {
    taxSwitch.addEventListener("change", () => {
        let taxInfo = document.getElementsByClassName("tax-info");

        for (let info of taxInfo) {
            if (info.style.display != "inline") {
                info.style.display = "inline";
            } else {
                info.style.display = "none";
            }
        }
    });
}
