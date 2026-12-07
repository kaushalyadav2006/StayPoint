const imagesInput = document.getElementById("listing-images");
const previewGrid = document.getElementById("photoUploadPreview");
const photoDropScope = document.getElementById("step-photos") || previewGrid;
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
let dragIndex = null;
let pendingInsertIndex = null;
let touchState = null;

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

function clearDragClasses() {
  previewGrid?.classList.remove("is-reordering");
  previewGrid?.querySelectorAll(".photo-upload-thumb").forEach((el) => {
    el.classList.remove("is-dragging", "is-drop-before", "is-drop-after");
  });
}

function getInsertionIndexFromPoint(clientX, clientY) {
  const thumbs = [...(previewGrid?.querySelectorAll(".photo-upload-thumb") || [])];
  if (!thumbs.length) return 0;

  const rects = thumbs.map((el, idx) => ({ idx, rect: el.getBoundingClientRect() }));
  let bestRowDist = Infinity;
  rects.forEach(({ rect }) => {
    const dist =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    if (dist < bestRowDist) bestRowDist = dist;
  });

  const rowItems = rects.filter(({ rect }) => {
    const dist =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    return dist <= bestRowDist + 12;
  });

  for (const { idx, rect } of rowItems) {
    if (clientX < rect.left + rect.width / 2) {
      return idx;
    }
  }
  return rowItems[rowItems.length - 1].idx + 1;
}

function toTargetIndex(rawInsertIndex, fromIndex) {
  return rawInsertIndex > fromIndex ? rawInsertIndex - 1 : rawInsertIndex;
}

function showInsertionIndicator(rawInsertIndex, fromIndex) {
  const thumbs = [...(previewGrid?.querySelectorAll(".photo-upload-thumb") || [])];
  thumbs.forEach((el) => el.classList.remove("is-drop-before", "is-drop-after"));
  if (rawInsertIndex === null || rawInsertIndex === undefined) return;

  const finalIndex = toTargetIndex(rawInsertIndex, fromIndex);
  if (finalIndex === fromIndex || !thumbs.length) return;

  if (rawInsertIndex < thumbs.length) {
    thumbs[rawInsertIndex]?.classList.add("is-drop-before");
  } else {
    thumbs[thumbs.length - 1]?.classList.add("is-drop-after");
  }
}

function movePhoto(fromIndex, toIndex, { restoreFocus = false } = {}) {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= selectedFiles.length ||
    toIndex >= selectedFiles.length
  ) {
    return;
  }
  const [moved] = selectedFiles.splice(fromIndex, 1);
  selectedFiles.splice(toIndex, 0, moved);
  syncInputFiles();
  renderSelectedPhotos({ focusThumbIndex: restoreFocus ? toIndex : null });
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

function renderSelectedPhotos({ restoreFocusTo = null, focusThumbIndex = null } = {}) {
  if (!previewGrid) return;

  dragIndex = null;
  pendingInsertIndex = null;
  touchState = null;
  clearDragClasses();
  clearPreviewUrls();
  previewGrid.innerHTML = "";

  if (!selectedFiles.length) {
    previewGrid.hidden = true;
    if (uploadTitle) uploadTitle.textContent = "Choose your best photos";
    if (uploadSubtitle) uploadSubtitle.textContent = "JPG or PNG · Select multiple files";
    if (previewCoverImg && previewCoverPlaceholder) {
      const defaultCoverUrl = previewCoverImg.dataset.defaultSrc || "";
      if (defaultCoverUrl) {
        previewCoverImg.src = defaultCoverUrl;
        previewCoverImg.hidden = false;
        previewCoverPlaceholder.hidden = true;
      } else {
        previewCoverImg.hidden = true;
        previewCoverImg.src = "";
        previewCoverPlaceholder.hidden = false;
      }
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
    if (selectedFiles.length >= 8) {
      uploadSubtitle.textContent = "Max 8 photos · Drag left or right to reorder";
    } else if (selectedFiles.length > 1) {
      uploadSubtitle.textContent = "Drag left or right anywhere to reorder · First is cover";
    } else {
      uploadSubtitle.textContent = "Click to change selection";
    }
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
    item.dataset.index = String(index);

    const canReorder = selectedFiles.length > 1;
    item.draggable = canReorder;
    if (canReorder) {
      item.tabIndex = 0;
      item.setAttribute(
        "aria-label",
        `Photo ${index + 1} of ${selectedFiles.length}${index === 0 ? ", Cover" : ""}. Drag left or right or use Left and Right arrow keys to reorder.`,
      );
    }

    const img = document.createElement("img");
    img.src = url;
    img.draggable = false;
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

    if (canReorder) {
      item.addEventListener("dragstart", (event) => {
        if (event.target?.closest?.(".photo-thumb-remove")) {
          event.preventDefault();
          return;
        }
        dragIndex = index;
        pendingInsertIndex = null;
        item.classList.add("is-dragging");
        previewGrid.classList.add("is-reordering");
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", String(index));
        }
      });

      item.addEventListener("dragend", () => {
        dragIndex = null;
        pendingInsertIndex = null;
        clearDragClasses();
      });

      item.addEventListener(
        "touchstart",
        (event) => {
          if (event.target?.closest?.(".photo-thumb-remove") || event.touches.length !== 1) return;
          const touch = event.touches[0];
          touchState = {
            fromIndex: index,
            startX: touch.clientX,
            startY: touch.clientY,
            dragging: false,
            insertIndex: null,
          };
        },
        { passive: true },
      );

      item.addEventListener(
        "touchmove",
        (event) => {
          if (!touchState || event.touches.length !== 1) return;
          const touch = event.touches[0];
          const dx = touch.clientX - touchState.startX;
          const dy = touch.clientY - touchState.startY;
          if (!touchState.dragging && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
            touchState.dragging = true;
            item.classList.add("is-dragging");
            previewGrid.classList.add("is-reordering");
          }
          if (!touchState.dragging) return;
          event.preventDefault();
          const rawIdx = getInsertionIndexFromPoint(touch.clientX, touch.clientY);
          touchState.insertIndex = rawIdx;
          showInsertionIndicator(rawIdx, touchState.fromIndex);
        },
        { passive: false },
      );

      item.addEventListener("touchend", () => {
        if (!touchState) return;
        const { dragging, fromIndex, insertIndex } = touchState;
        touchState = null;
        clearDragClasses();
        if (dragging && insertIndex !== null) {
          const targetIdx = toTargetIndex(insertIndex, fromIndex);
          if (targetIdx !== fromIndex) {
            movePhoto(fromIndex, targetIdx);
          }
        }
      });

      item.addEventListener("touchcancel", () => {
        touchState = null;
        clearDragClasses();
      });

      item.addEventListener("keydown", (event) => {
        if (event.target !== item) return;
        if (event.key === "ArrowLeft" && index > 0) {
          event.preventDefault();
          movePhoto(index, index - 1, { restoreFocus: true });
        } else if (event.key === "ArrowRight" && index < selectedFiles.length - 1) {
          event.preventDefault();
          movePhoto(index, index + 1, { restoreFocus: true });
        }
      });
    }

    item.appendChild(removeBtn);
    previewGrid.appendChild(item);
  });

  previewGrid.hidden = false;

  if (typeof restoreFocusTo === "number") {
    const nextButtons = previewGrid.querySelectorAll(".photo-thumb-remove");
    nextButtons[restoreFocusTo]?.focus();
  } else if (typeof focusThumbIndex === "number") {
    const thumbs = previewGrid.querySelectorAll(".photo-upload-thumb");
    thumbs[focusThumbIndex]?.focus();
  }
}

[titleInput, priceInput, locationInput, countryInput].forEach((input) => {
  input?.addEventListener("input", updateLiveCardPreview);
});
categorySelect?.addEventListener("change", updateLiveCardPreview);
updateLiveCardPreview();

if (photoDropScope && previewGrid) {
  photoDropScope.addEventListener("dragover", (event) => {
    if (dragIndex === null) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    const rawIdx = getInsertionIndexFromPoint(event.clientX, event.clientY);
    pendingInsertIndex = rawIdx;
    showInsertionIndicator(rawIdx, dragIndex);
  });

  photoDropScope.addEventListener("drop", (event) => {
    if (dragIndex === null) return;
    event.preventDefault();
    const from = dragIndex;
    const rawIdx =
      typeof event.clientX === "number" && typeof event.clientY === "number"
        ? getInsertionIndexFromPoint(event.clientX, event.clientY)
        : pendingInsertIndex;
    dragIndex = null;
    pendingInsertIndex = null;
    clearDragClasses();
    if (rawIdx !== null && rawIdx !== undefined) {
      const targetIdx = toTargetIndex(rawIdx, from);
      if (targetIdx !== from) {
        movePhoto(from, targetIdx);
      }
    }
  });
}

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
