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

function clearPreviewUrls() {
  activeUrls.forEach((url) => URL.revokeObjectURL(url));
  activeUrls = [];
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

[titleInput, priceInput, locationInput, countryInput].forEach((input) => {
  input?.addEventListener("input", updateLiveCardPreview);
});
categorySelect?.addEventListener("change", updateLiveCardPreview);
updateLiveCardPreview();

if (imagesInput && previewGrid) {
  imagesInput.addEventListener("change", () => {
    clearPreviewUrls();
    previewGrid.innerHTML = "";

    const files = [...(imagesInput.files || [])].filter((f) => f.type.startsWith("image/")).slice(0, 8);
    if (!files.length) {
      previewGrid.hidden = true;
      if (uploadTitle) uploadTitle.textContent = "Choose your best photos";
      if (uploadSubtitle) uploadSubtitle.textContent = "JPG or PNG · Select multiple files";
      if (previewCoverImg && previewCoverPlaceholder) {
        previewCoverImg.hidden = true;
        previewCoverImg.src = "";
        previewCoverPlaceholder.hidden = false;
      }
      return;
    }

    if (uploadTitle) {
      uploadTitle.textContent = `${files.length} ${files.length === 1 ? "photo" : "photos"} selected`;
    }
    if (uploadSubtitle) {
      uploadSubtitle.textContent = files.length >= 8 ? "Maximum 8 photos selected" : "Click to change selection";
    }

    files.forEach((file, index) => {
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

      previewGrid.appendChild(item);
    });

    previewGrid.hidden = false;
  });
}
