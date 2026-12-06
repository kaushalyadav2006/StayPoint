const imagesInput = document.getElementById("listing-images");
const previewGrid = document.getElementById("photoUploadPreview");
const uploadTitle = document.getElementById("photoUploadTitle");
const uploadSubtitle = document.getElementById("photoUploadSubtitle");

const previewCoverImg = document.getElementById("previewCoverImg");
const previewCoverPlaceholder = document.getElementById("previewCoverPlaceholder");
const previewCategory = document.getElementById("previewCategory");
const previewTitle = document.getElementById("previewTitle");
const previewLocationText = document.querySelector("#previewLocation span");
const previewPrice = document.getElementById("previewPrice");
const previewGstPrice = document.getElementById("previewGstPrice");

const titleInput = document.getElementById("title");
const priceInput = document.getElementById("price");
const locationInput = document.getElementById("location");
const countryInput = document.getElementById("country");
const categorySelect = document.getElementById("category");

let activeUrls = [];
let selectedFiles = [];

function clearPreviewUrls() {
  activeUrls.forEach((url) => URL.revokeObjectURL(url));
  activeUrls = [];
}

function syncInputFiles() {
  if (!imagesInput) return;
  if (typeof DataTransfer === "function") {
    const dt = new DataTransfer();
    selectedFiles.forEach((file) => dt.items.add(file));
    imagesInput.files = dt.files;
  } else if (!selectedFiles.length) {
    imagesInput.value = "";
  }
}

function updateLiveCardPreview() {
  if (previewTitle) {
    const val = (titleInput?.value || "").trim();
    previewTitle.textContent = val || "Your stay title";
  }

  if (previewLocationText) {
    const loc = (locationInput?.value || "").trim();
    const ctry = (countryInput?.value || "").trim();
    const combined = [loc, ctry].filter(Boolean).join(", ");
    previewLocationText.textContent = combined || "City, Country";
  }

  if (previewCategory) {
    const cat = (categorySelect?.value || "").trim();
    previewCategory.textContent = cat || "Stay";
  }

  if (previewPrice && previewGstPrice) {
    const numeric = Number(priceInput?.value);
    const base = Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : 1200;
    const total = Math.round(base * 1.18);
    previewPrice.textContent = `₹ ${base.toLocaleString("en-IN")}`;
    previewGstPrice.textContent = `₹ ${total.toLocaleString("en-IN")} incl. GST`;
  }
}

function renderSelectedPhotos({ restoreFocusTo = null } = {}) {
  if (!previewGrid) return;

  clearPreviewUrls();
  previewGrid.innerHTML = "";

  if (!selectedFiles.length) {
    previewGrid.hidden = true;
    if (uploadTitle) uploadTitle.textContent = "Choose your best photos";
    if (uploadSubtitle) uploadSubtitle.textContent = "JPG or PNG · Select multiple files";
    if (previewCoverImg && previewCoverPlaceholder) {
      previewCoverImg.hidden = true;
      previewCoverImg.src = "";
      previewCoverPlaceholder.hidden = false;
    }
    if (restoreFocusTo === "input") {
      imagesInput?.focus();
    }
    return;
  }

  if (uploadTitle) {
    uploadTitle.textContent = `${selectedFiles.length} ${selectedFiles.length === 1 ? "photo" : "photos"} selected`;
  }
  if (uploadSubtitle) {
    uploadSubtitle.textContent =
      selectedFiles.length >= 8 ? "Maximum 8 photos selected" : "Click to change selection";
  }

  selectedFiles.forEach((file, index) => {
    const url = URL.createObjectURL(file);
    activeUrls.push(url);

    if (index === 0 && previewCoverImg && previewCoverPlaceholder) {
      previewCoverImg.src = url;
      previewCoverImg.hidden = false;
      previewCoverPlaceholder.hidden = true;
    }

    const item = document.createElement("div");
    item.className = "photo-upload-thumb";

    const img = document.createElement("img");
    img.src = url;
    img.alt = file.name || `Selected photo ${index + 1}`;
    item.appendChild(img);

    if (index === 0) {
      const coverBadge = document.createElement("span");
      coverBadge.textContent = "Cover";
      item.appendChild(coverBadge);
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "photo-thumb-remove";
    removeBtn.setAttribute(
      "aria-label",
      `Remove photo ${index + 1}${file.name ? `: ${file.name}` : ""}`,
    );

    const icon = document.createElement("i");
    icon.className = "fa-solid fa-xmark";
    icon.setAttribute("aria-hidden", "true");
    removeBtn.appendChild(icon);

    removeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const viaKeyboard = event.detail === 0;
      selectedFiles.splice(index, 1);
      syncInputFiles();

      if (viaKeyboard) {
        const nextFocus = selectedFiles.length
          ? Math.min(index, selectedFiles.length - 1)
          : "input";
        renderSelectedPhotos({ restoreFocusTo: nextFocus });
      } else {
        renderSelectedPhotos();
      }
    });

    item.appendChild(removeBtn);
    previewGrid.appendChild(item);
  });

  previewGrid.hidden = false;

  if (typeof restoreFocusTo === "number") {
    const nextButtons = previewGrid.querySelectorAll(".photo-thumb-remove");
    nextButtons[restoreFocusTo]?.focus();
  }
}

[titleInput, priceInput, locationInput, countryInput].forEach((input) => {
  input?.addEventListener("input", updateLiveCardPreview);
});
categorySelect?.addEventListener("change", updateLiveCardPreview);
updateLiveCardPreview();

if (imagesInput && previewGrid) {
  imagesInput.addEventListener("change", () => {
    const rawPicked = [...(imagesInput.files || [])];
    if (!rawPicked.length) {
      if (selectedFiles.length) {
        syncInputFiles();
      }
      return;
    }

    selectedFiles = rawPicked.filter((f) => f.type.startsWith("image/")).slice(0, 8);
    syncInputFiles();
    renderSelectedPhotos();
  });
}
