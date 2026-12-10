if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js");
}

const profilePictureForm = document.querySelector(".profile-picture-form");
const profileAvatarTrigger = document.getElementById("profileAvatarTrigger");
const profileAvatarMenu = document.getElementById("profileAvatarMenu");
const profileAvatarMenuList = profileAvatarMenu?.querySelector('[focusgroup~="menu"]');
const profilePictureInput = document.getElementById("profilePicture");
const updatePictureButton = profileAvatarMenu?.querySelector('[data-avatar-action="update"]');
const profileCropDialog = document.getElementById("profileCropDialog");
const profileCropStage = document.getElementById("profileCropStage");
const profileCropImage = document.getElementById("profileCropImage");
const profileCropControls = document.getElementById("profileCropControls");
const profileCropZoom = document.getElementById("profileCropZoom");
const profileCropError = document.getElementById("profileCropError");
const applyProfileCropButton = document.getElementById("applyProfileCrop");

let enterMenuOnOpen = false;
let openedViaPointer = false;
let cropObjectUrl = null;
let baseCropScale = 1;
let cropScale = 1;
let cropLeft = 0;
let cropTop = 0;
let dragStart = null;
let isUploadingCrop = false;

function getMenuItems() {
  if (!profileAvatarMenuList) return [];
  return [...profileAvatarMenuList.querySelectorAll("button")].filter(
    (item) => !item.disabled && item.getAttribute("aria-disabled") !== "true",
  );
}

function positionMenuFallback() {
  if (!profileAvatarTrigger || !profileAvatarMenu) return;
  if (typeof CSS !== "undefined" && CSS.supports?.("position-area", "block-end")) return;

  const triggerRect = profileAvatarTrigger.getBoundingClientRect();
  const menuRect = profileAvatarMenu.getBoundingClientRect();
  const gap = 10;
  const viewportPadding = 12;

  let top = triggerRect.bottom + gap;
  if (top + menuRect.height > window.innerHeight - viewportPadding && triggerRect.top - gap - menuRect.height >= viewportPadding) {
    top = triggerRect.top - gap - menuRect.height;
  }

  let left = triggerRect.left + triggerRect.width / 2 - menuRect.width / 2;
  left = Math.max(viewportPadding, Math.min(left, window.innerWidth - menuRect.width - viewportPadding));

  profileAvatarMenu.style.left = `${left}px`;
  profileAvatarMenu.style.top = `${top}px`;
}

if (profileAvatarMenuList && !("focusGroup" in HTMLElement.prototype)) {
  profileAvatarMenuList.setAttribute("role", "menu");
  profileAvatarMenuList.querySelectorAll("button:not([role])").forEach((item) => {
    item.setAttribute("role", "menuitem");
  });
  profileAvatarMenuList.addEventListener(
    "keydown",
    (event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = getMenuItems();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : current < 0
              ? 0
              : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      event.stopImmediatePropagation();
      items[next].focus({ preventScroll: true });
    },
    true,
  );
}

if (profileAvatarTrigger && profileAvatarMenu) {
  profileAvatarTrigger.addEventListener("pointerdown", () => {
    openedViaPointer = true;
  });

  profileAvatarTrigger.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      openedViaPointer = false;
      enterMenuOnOpen = true;
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      openedViaPointer = false;
      if (profileAvatarMenu.matches(":popover-open")) {
        getMenuItems()[0]?.focus({ preventScroll: true });
      } else {
        enterMenuOnOpen = true;
        profileAvatarTrigger.click();
      }
    }
  });

  profileAvatarMenu.addEventListener("toggle", (event) => {
    const isOpen = event.newState === "open" || profileAvatarMenu.matches(":popover-open");
    profileAvatarTrigger.setAttribute("aria-expanded", String(isOpen));

    if (isOpen) {
      positionMenuFallback();
      if (enterMenuOnOpen) {
        enterMenuOnOpen = false;
        getMenuItems()[0]?.focus({ preventScroll: true });
      } else if (openedViaPointer) {
        openedViaPointer = false;
        profileAvatarTrigger.focus({ preventScroll: true });
      }
    } else {
      enterMenuOnOpen = false;
    }
  });

  profileAvatarMenu.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      profileAvatarMenu.hidePopover?.();
    } else if (event.key === "Escape") {
      event.preventDefault();
      profileAvatarMenu.hidePopover?.();
      profileAvatarTrigger.focus({ preventScroll: true });
    }
  });

  profileAvatarMenuList?.addEventListener("pointermove", (event) => {
    const item = event.target.closest("button");
    if (!item || !profileAvatarMenuList.contains(item)) return;
    item.focus({ preventScroll: true });
  });
}

if (updatePictureButton && profilePictureInput) {
  updatePictureButton.addEventListener("click", () => {
    profileAvatarMenu?.hidePopover?.();
    profilePictureInput.click();
  });
}

function setCropError(message) {
  if (!profileCropError) return;
  profileCropError.textContent = message;
  profileCropError.hidden = !message;
}

function openCropDialog() {
  if (!profileCropDialog) return;
  if (typeof profileCropDialog.showModal === "function") {
    profileCropDialog.showModal();
  } else {
    profileCropDialog.setAttribute("open", "");
  }
}

function closeCropDialog() {
  if (!profileCropDialog) return;
  if (typeof profileCropDialog.close === "function" && profileCropDialog.open) {
    profileCropDialog.close();
  } else {
    profileCropDialog.removeAttribute("open");
    resetCropState();
  }
}

function resetCropState() {
  if (cropObjectUrl) URL.revokeObjectURL(cropObjectUrl);
  cropObjectUrl = null;
  dragStart = null;
  if (profileCropImage) {
    profileCropImage.onload = null;
    profileCropImage.onerror = null;
    profileCropImage.removeAttribute("src");
    profileCropImage.style.cssText = "";
  }
  if (profileCropStage) {
    profileCropStage.hidden = false;
    profileCropStage.classList.remove("is-dragging");
  }
  if (profileCropControls) profileCropControls.hidden = false;
  setCropError("");
  if (!isUploadingCrop && profilePictureInput) profilePictureInput.value = "";
  isUploadingCrop = false;
}

function cropStageSize() {
  return profileCropStage?.clientWidth || 300;
}

function constrainCropPosition() {
  if (!profileCropImage) return;
  const stageSize = cropStageSize();
  const imageWidth = profileCropImage.naturalWidth * cropScale;
  const imageHeight = profileCropImage.naturalHeight * cropScale;
  cropLeft = Math.min(0, Math.max(stageSize - imageWidth, cropLeft));
  cropTop = Math.min(0, Math.max(stageSize - imageHeight, cropTop));
  profileCropImage.style.width = `${imageWidth}px`;
  profileCropImage.style.height = `${imageHeight}px`;
  profileCropImage.style.left = `${cropLeft}px`;
  profileCropImage.style.top = `${cropTop}px`;
}

function setCropScale(nextScale) {
  if (!profileCropImage) return;
  const stageSize = cropStageSize();
  const previousScale = cropScale;
  cropScale = nextScale;
  cropLeft = stageSize / 2 - ((stageSize / 2 - cropLeft) / previousScale) * cropScale;
  cropTop = stageSize / 2 - ((stageSize / 2 - cropTop) / previousScale) * cropScale;
  constrainCropPosition();
}

function showCropError(message) {
  if (profileCropStage) profileCropStage.hidden = true;
  if (profileCropControls) profileCropControls.hidden = true;
  if (applyProfileCropButton) applyProfileCropButton.disabled = true;
  setCropError(message);
  openCropDialog();
}

function initializeCropPreview() {
  if (!profileCropImage || !profileCropStage) return;
  const stageSize = cropStageSize();
  baseCropScale = Math.max(
    stageSize / profileCropImage.naturalWidth,
    stageSize / profileCropImage.naturalHeight,
  );
  cropScale = baseCropScale;
  cropLeft = (stageSize - profileCropImage.naturalWidth * cropScale) / 2;
  cropTop = (stageSize - profileCropImage.naturalHeight * cropScale) / 2;
  if (profileCropZoom) profileCropZoom.value = "1";
  if (applyProfileCropButton) applyProfileCropButton.disabled = false;
  constrainCropPosition();
}

function setAvatarPreview(url) {
  if (!profileAvatarTrigger) return;
  const existingPreview = profileAvatarTrigger.querySelector("img");
  if (existingPreview) {
    existingPreview.src = url;
  } else {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "Profile picture preview";
    profileAvatarTrigger.prepend(image);
    profileAvatarTrigger.querySelector("span:not(.profile-picture-camera)")?.remove();
  }
}

function createCroppedFile() {
  return new Promise((resolve, reject) => {
    if (!profileCropImage) {
      reject(new Error("The photo crop preview is unavailable."));
      return;
    }

    const stageSize = cropStageSize();
    const sourceX = -cropLeft / cropScale;
    const sourceY = -cropTop / cropScale;
    const sourceSize = stageSize / cropScale;
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context) {
      reject(new Error("Your browser could not prepare the cropped photo."));
      return;
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(
      profileCropImage,
      sourceX,
      sourceY,
      sourceSize,
      sourceSize,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const sourceFile = profilePictureInput?.files?.[0];
    const isPng =
      sourceFile?.type === "image/png" ||
      (!sourceFile?.type && /\.png$/i.test(sourceFile?.name || ""));
    const outputType = isPng ? "image/png" : "image/jpeg";
    const extension = outputType === "image/png" ? "png" : "jpg";
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("The cropped photo could not be created. Please try another image."));
        return;
      }
      resolve(new File([blob], `profile-photo.${extension}`, { type: outputType }));
    }, outputType, outputType === "image/jpeg" ? 0.92 : undefined);
  });
}

if (profilePictureInput && profileCropDialog && profileCropImage) {
  profilePictureInput.addEventListener("change", () => {
    const file = profilePictureInput.files?.[0];
    if (!file) return;

    setCropError("");
    const hasSupportedMimeType = ["image/jpeg", "image/png"].includes(file.type);
    const hasSupportedExtension = /\.(jpe?g|png)$/i.test(file.name);
    if (!hasSupportedMimeType && (file.type || !hasSupportedExtension)) {
      showCropError("Choose a JPG or PNG image to crop.");
      return;
    }

    cropObjectUrl = URL.createObjectURL(file);
    profileCropImage.onload = () => {
      profileCropStage.hidden = false;
      profileCropControls.hidden = false;
      openCropDialog();
      requestAnimationFrame(() => {
        initializeCropPreview();
        profileCropStage.focus({ preventScroll: true });
      });
    };
    profileCropImage.onerror = () => {
      showCropError("This image could not be opened. Please choose another photo.");
    };
    profileCropImage.src = cropObjectUrl;
  });

  profileCropZoom?.addEventListener("input", () => {
    setCropScale(baseCropScale * Number(profileCropZoom.value));
  });

  profileCropStage?.addEventListener("pointerdown", (event) => {
    if (!profileCropImage.naturalWidth || event.button !== 0) return;
    event.preventDefault();
    dragStart = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      left: cropLeft,
      top: cropTop,
    };
    profileCropStage.classList.add("is-dragging");
    profileCropStage.setPointerCapture(event.pointerId);
  });

  profileCropStage?.addEventListener("pointermove", (event) => {
    if (!dragStart) return;
    cropLeft = dragStart.left + event.clientX - dragStart.pointerX;
    cropTop = dragStart.top + event.clientY - dragStart.pointerY;
    constrainCropPosition();
  });

  const stopCropDrag = () => {
    dragStart = null;
    profileCropStage?.classList.remove("is-dragging");
  };
  profileCropStage?.addEventListener("pointerup", stopCropDrag);
  profileCropStage?.addEventListener("pointercancel", stopCropDrag);
  profileCropStage?.addEventListener("lostpointercapture", stopCropDrag);
  profileCropStage?.addEventListener("keydown", (event) => {
    const movement = event.shiftKey ? 20 : 5;
    if (event.key === "ArrowLeft") cropLeft -= movement;
    else if (event.key === "ArrowRight") cropLeft += movement;
    else if (event.key === "ArrowUp") cropTop -= movement;
    else if (event.key === "ArrowDown") cropTop += movement;
    else return;
    event.preventDefault();
    constrainCropPosition();
  });

  applyProfileCropButton?.addEventListener("click", async () => {
    if (applyProfileCropButton.disabled || !profilePictureForm) return;
    applyProfileCropButton.disabled = true;
    setCropError("");
    try {
      const croppedFile = await createCroppedFile();
      const transfer = new DataTransfer();
      transfer.items.add(croppedFile);
      profilePictureInput.files = transfer.files;
      isUploadingCrop = true;
      setAvatarPreview(URL.createObjectURL(croppedFile));
      closeCropDialog();
      profilePictureForm.requestSubmit();
    } catch (error) {
      applyProfileCropButton.disabled = false;
      setCropError(error.message || "The photo could not be cropped. Please try again.");
    }
  });

  document.getElementById("cancelProfileCrop")?.addEventListener("click", closeCropDialog);
  document.getElementById("closeProfileCropDialog")?.addEventListener("click", closeCropDialog);
  profileCropDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeCropDialog();
  });
  profileCropDialog.addEventListener("close", resetCropState);
}
