(() => {
  const MAX_PHOTOS = 8;

  const imagesInput = document.getElementById("listing-images");
  const previewGrid = document.getElementById("photoUploadPreview");
  const photoDropZone = document.getElementById("photoDropZone") || document.querySelector(".photo-upload-box");
  const photoDropScope = document.getElementById("step-photos") || previewGrid;
  const uploadTitle = document.getElementById("photoUploadTitle");
  const uploadSubtitle = document.getElementById("photoUploadSubtitle");
  const photoOrderInput = document.getElementById("photoOrderInput");
  const existingImagesScript = document.getElementById("existingImagesData");
  const photoGalleryError = document.getElementById("photoGalleryError");
  const listingForm =
    document.querySelector(".edit-listing-form") ||
    document.querySelector(".new-listing-form");

  const previewCoverImg = document.getElementById("previewCoverImg");
  const previewCoverPlaceholder = document.getElementById("previewCoverPlaceholder");
  const previewCategory = document.getElementById("previewCategory");
  const previewTitle = document.getElementById("previewTitle");
  const previewLocationText = document.querySelector("#previewLocation span");
  const previewPrice = document.getElementById("previewPrice");
  const previewGstPrice = document.getElementById("previewGstPrice");

  const mobilePreviewCoverImg = document.getElementById("mobilePreviewCoverImg");
  const mobilePreviewCoverPlaceholder = document.getElementById("mobilePreviewCoverPlaceholder");
  const mobilePreviewCategory = document.getElementById("mobilePreviewCategory");
  const mobilePreviewTitle = document.getElementById("mobilePreviewTitle");
  const mobilePreviewLocationText = document.querySelector("#mobilePreviewLocation span");
  const mobilePreviewPrice = document.getElementById("mobilePreviewPrice");
  const mobilePreviewGstPrice = document.getElementById("mobilePreviewGstPrice");

  const wizardGstBase = document.getElementById("wizardGstBase");
  const wizardGstSlabLabel = document.getElementById("wizardGstSlabLabel");
  const wizardGstTax = document.getElementById("wizardGstTax");
  const wizardGstGuestTotal = document.getElementById("wizardGstGuestTotal");

  const titleInput = document.getElementById("title");
  const priceInput = document.getElementById("price");
  const gstRateSelect = document.getElementById("gstRate");
  const locationInput = document.getElementById("location");
  const countryInput = document.getElementById("country");
  const categorySelect = document.getElementById("category");

  let galleryItems = [];
  let dragIndex = null;
  let pendingInsertIndex = null;
  let touchState = null;

  function loadInitialExistingImages() {
    if (!existingImagesScript) return [];
    try {
      const parsed = JSON.parse(existingImagesScript.textContent || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item.url === "string" && item.url.trim())
        .slice(0, MAX_PHOTOS)
        .map((item) => ({
          kind: "existing",
          url: item.url.trim(),
          filename: typeof item.filename === "string" ? item.filename : "",
        }));
    } catch {
      return [];
    }
  }

  function revokeItemUrl(item) {
    if (item?.kind === "new" && item.objectUrl && typeof URL?.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(item.objectUrl);
      } catch {
        // Ignore URL cleanup errors.
      }
    }
  }

  function syncFormPayload() {
    const newFiles = [];
    const orderTokens = galleryItems.map((item) => {
      if (item.kind === "existing") {
        return { kind: "existing", url: item.url, filename: item.filename || "" };
      }
      const newIndex = newFiles.length;
      newFiles.push(item.file);
      return { kind: "new", newIndex };
    });

    if (imagesInput) {
      if (typeof DataTransfer === "function") {
        const dt = new DataTransfer();
        newFiles.forEach((file) => dt.items.add(file));
        imagesInput.files = dt.files;
      } else if (!newFiles.length) {
        imagesInput.value = "";
      }
    }

    if (photoOrderInput) {
      photoOrderInput.value = JSON.stringify(orderTokens);
    }

    if (photoGalleryError) {
      photoGalleryError.hidden = galleryItems.length > 0;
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
      fromIndex >= galleryItems.length ||
      toIndex >= galleryItems.length
    ) {
      return;
    }
    const [moved] = galleryItems.splice(fromIndex, 1);
    galleryItems.splice(toIndex, 0, moved);
    syncFormPayload();
    renderGallery({ focusThumbIndex: restoreFocus ? toIndex : null });
  }

  function appendFiles(fileList) {
    const incoming = [...(fileList || [])].filter((f) => f && f.type?.startsWith("image/"));
    if (!incoming.length) return;

    const existingKeys = new Set(
      galleryItems
        .filter((item) => item.kind === "new")
        .map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`),
    );

    const remainingSlots = MAX_PHOTOS - galleryItems.length;
    if (remainingSlots <= 0) {
      if (uploadSubtitle) {
        uploadSubtitle.textContent = `Maximum of ${MAX_PHOTOS} photos reached · Remove one to add more`;
      }
      return;
    }

    let added = 0;
    for (const file of incoming) {
      if (added >= remainingSlots) break;
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      const objectUrl =
        typeof URL?.createObjectURL === "function" ? URL.createObjectURL(file) : "";
      galleryItems.push({ kind: "new", file, objectUrl });
      added += 1;
    }

    syncFormPayload();
    renderGallery();
  }

  function updateLiveCardPreview() {
    const titleVal = (titleInput?.value || "").trim() || "Your stay title";
    if (previewTitle) previewTitle.textContent = titleVal;
    if (mobilePreviewTitle) mobilePreviewTitle.textContent = titleVal;

    const loc = (locationInput?.value || "").trim();
    const ctry = (countryInput?.value || "").trim();
    const combinedLocation = [loc, ctry].filter(Boolean).join(", ") || "City, Country";
    if (previewLocationText) previewLocationText.textContent = combinedLocation;
    if (mobilePreviewLocationText) mobilePreviewLocationText.textContent = combinedLocation;

    const catVal = (categorySelect?.value || "").trim() || "Stay";
    if (previewCategory) previewCategory.textContent = catVal;
    if (mobilePreviewCategory) mobilePreviewCategory.textContent = catVal;

    const numeric = Number(priceInput?.value);
    const hasPrice = Boolean(String(priceInput?.value || "").trim()) && Number.isFinite(numeric) && numeric > 0;
    const base = hasPrice ? Math.round(numeric) : null;
    const gstOverride = gstRateSelect?.value === "0" ? 0 : null;
    const quote =
      base !== null
        ? window.StayPointPricing && typeof window.StayPointPricing.priceQuote === "function"
          ? window.StayPointPricing.priceQuote({
              nightlyRate: base,
              gstRate: gstOverride,
              nights: 1,
            })
          : (() => {
              const rate =
                gstOverride === 0
                  ? 0
                  : base <= 1000
                    ? 0
                    : base <= 7500
                      ? 0.05
                      : 0.18;
              const pct = Number((rate * 100).toFixed(2));
              return {
                gstAmount: Math.round(base * rate),
                totalAmount: base + Math.round(base * rate),
                gstSummaryLabel: rate > 0 ? `${pct}% GST` : "GST exempt (0%)",
              };
            })()
        : null;

    const priceText = base !== null ? `₹ ${base.toLocaleString("en-IN")}` : "₹ —";
    const gstText = quote
      ? `₹ ${quote.totalAmount.toLocaleString("en-IN")} (${quote.gstSummaryLabel})`
      : "Enter price to preview GST";

    if (previewPrice) previewPrice.textContent = priceText;
    if (previewGstPrice) previewGstPrice.textContent = gstText;
    if (mobilePreviewPrice) mobilePreviewPrice.textContent = priceText;
    if (mobilePreviewGstPrice) mobilePreviewGstPrice.textContent = gstText;

    if (wizardGstBase) wizardGstBase.textContent = base !== null ? `₹ ${base.toLocaleString("en-IN")}` : "—";
    if (wizardGstSlabLabel) {
      wizardGstSlabLabel.textContent = quote ? quote.gstSummaryLabel : "Automatic GST";
    }
    if (wizardGstTax) {
      wizardGstTax.textContent = quote ? `₹ ${Number(quote.gstAmount || 0).toLocaleString("en-IN")}` : "—";
    }
    if (wizardGstGuestTotal) {
      wizardGstGuestTotal.textContent = quote ? `₹ ${quote.totalAmount.toLocaleString("en-IN")}` : "—";
    }
  }

  function renderGallery({ restoreFocusTo = null, focusThumbIndex = null } = {}) {
    if (!previewGrid) return;

    dragIndex = null;
    pendingInsertIndex = null;
    touchState = null;
    clearDragClasses();
    previewGrid.innerHTML = "";

    const isEditMode = Boolean(existingImagesScript);

    if (!galleryItems.length) {
      previewGrid.hidden = true;
      if (uploadTitle) {
        uploadTitle.textContent = isEditMode ? "Add photos" : "Choose your best photos";
      }
      if (uploadSubtitle) {
        uploadSubtitle.textContent = "Drag & drop files here or click Browse · JPG or PNG";
      }
      if (previewCoverImg && previewCoverPlaceholder) {
        previewCoverImg.hidden = true;
        previewCoverImg.src = "";
        previewCoverPlaceholder.hidden = false;
      }
      if (mobilePreviewCoverImg && mobilePreviewCoverPlaceholder) {
        mobilePreviewCoverImg.hidden = true;
        mobilePreviewCoverImg.src = "";
        mobilePreviewCoverPlaceholder.hidden = false;
      }
      if (restoreFocusTo === "input") {
        imagesInput?.focus();
      }
      return;
    }

    if (uploadTitle) {
      const newCount = galleryItems.filter((item) => item.kind === "new").length;
      if (isEditMode) {
        uploadTitle.textContent =
          newCount > 0
            ? `${galleryItems.length} photos (${newCount} new) · Add more`
            : `${galleryItems.length} ${galleryItems.length === 1 ? "photo" : "photos"} in gallery · Add more`;
      } else {
        uploadTitle.textContent = `${galleryItems.length} ${galleryItems.length === 1 ? "photo" : "photos"} selected`;
      }
    }

    if (uploadSubtitle) {
      if (galleryItems.length >= MAX_PHOTOS) {
        uploadSubtitle.textContent = `Max ${MAX_PHOTOS} photos · Drag left or right to reorder`;
      } else if (galleryItems.length > 1) {
        uploadSubtitle.textContent = "Drag thumbnails left or right to reorder · First is cover";
      } else {
        uploadSubtitle.textContent = "Drag & drop or click Browse to add more photos";
      }
    }

    galleryItems.forEach((itemData, index) => {
      const displayUrl = itemData.kind === "existing" ? itemData.url : itemData.objectUrl;

      if (index === 0 && displayUrl) {
        if (previewCoverImg && previewCoverPlaceholder) {
          previewCoverImg.src = displayUrl;
          previewCoverImg.hidden = false;
          previewCoverPlaceholder.hidden = true;
        }
        if (mobilePreviewCoverImg && mobilePreviewCoverPlaceholder) {
          mobilePreviewCoverImg.src = displayUrl;
          mobilePreviewCoverImg.hidden = false;
          mobilePreviewCoverPlaceholder.hidden = true;
        }
      }

      const item = document.createElement("div");
      item.className = "photo-upload-thumb";
      item.dataset.index = String(index);

      const canReorder = galleryItems.length > 1;
      item.draggable = canReorder;
      if (canReorder) {
        item.tabIndex = 0;
        item.setAttribute(
          "aria-label",
          `Photo ${index + 1} of ${galleryItems.length}${index === 0 ? ", Cover" : ""}. Drag left or right or use Left and Right arrow keys to reorder.`,
        );
      }

      const img = document.createElement("img");
      img.src = displayUrl;
      img.draggable = false;
      img.alt =
        itemData.kind === "new"
          ? itemData.file.name || `Selected photo ${index + 1}`
          : `Listing photo ${index + 1}`;
      item.appendChild(img);

      if (index === 0) {
        const coverBadge = document.createElement("span");
        coverBadge.textContent = "Cover";
        item.appendChild(coverBadge);
      } else if (itemData.kind === "new" && isEditMode) {
        const newBadge = document.createElement("span");
        newBadge.textContent = "New";
        item.appendChild(newBadge);
      }

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "photo-thumb-remove";
      removeBtn.setAttribute("aria-label", `Remove photo ${index + 1}`);

      const icon = document.createElement("i");
      icon.className = "fa-solid fa-xmark";
      icon.setAttribute("aria-hidden", "true");
      removeBtn.appendChild(icon);

      removeBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const viaKeyboard = event.detail === 0;
        const [removed] = galleryItems.splice(index, 1);
        revokeItemUrl(removed);
        syncFormPayload();

        if (viaKeyboard) {
          const nextFocus = galleryItems.length
            ? Math.min(index, galleryItems.length - 1)
            : "input";
          renderGallery({ restoreFocusTo: nextFocus });
        } else {
          renderGallery();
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
          } else if (event.key === "ArrowRight" && index < galleryItems.length - 1) {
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
  gstRateSelect?.addEventListener("change", updateLiveCardPreview);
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

  // Allow dragging image files directly onto the photo drop zone
  if (photoDropZone && previewGrid) {
    const hasDroppedFiles = (event) => {
      const types = event.dataTransfer?.types;
      return types ? [...types].includes("Files") : false;
    };

    photoDropZone.addEventListener("dragenter", (event) => {
      if (dragIndex !== null || !hasDroppedFiles(event)) return;
      event.preventDefault();
      photoDropZone.classList.add("is-file-dragover");
    });

    photoDropZone.addEventListener("dragover", (event) => {
      if (dragIndex !== null || !hasDroppedFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      photoDropZone.classList.add("is-file-dragover");
    });

    photoDropZone.addEventListener("dragleave", (event) => {
      if (!photoDropZone.contains(event.relatedTarget)) {
        photoDropZone.classList.remove("is-file-dragover");
      }
    });

    photoDropZone.addEventListener("drop", (event) => {
      if (dragIndex !== null) return;
      const droppedFiles = event.dataTransfer?.files;
      photoDropZone.classList.remove("is-file-dragover");
      if (!droppedFiles?.length) return;
      event.preventDefault();
      event.stopPropagation();
      appendFiles(droppedFiles);
    });
  }

  if (imagesInput && previewGrid) {
    imagesInput.addEventListener("change", () => {
      const picked = [...(imagesInput.files || [])];
      if (!picked.length) {
        syncFormPayload();
        return;
      }
      appendFiles(picked);
    });
  }

  if (listingForm && existingImagesScript) {
    listingForm.addEventListener("submit", (event) => {
      syncFormPayload();
      if (galleryItems.length === 0) {
        event.preventDefault();
        event.stopPropagation();
        if (photoGalleryError) photoGalleryError.hidden = false;
        imagesInput?.focus();
      }
    });
  }

  window.staypointWizardPhotoCount = () => galleryItems.length;

  galleryItems = loadInitialExistingImages();
  if (galleryItems.length) {
    syncFormPayload();
    renderGallery();
  }
})();
