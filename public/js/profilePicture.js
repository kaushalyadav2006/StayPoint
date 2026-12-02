if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js");
}

const profilePictureForm = document.querySelector(".profile-picture-form");
const profileAvatarTrigger = document.getElementById("profileAvatarTrigger");
const profileAvatarMenu = document.getElementById("profileAvatarMenu");
const profileAvatarMenuList = profileAvatarMenu?.querySelector('[focusgroup~="menu"]');
const profilePictureInput = document.getElementById("profilePicture");
const updatePictureButton = profileAvatarMenu?.querySelector('[data-avatar-action="update"]');

let enterMenuOnOpen = false;
let openedViaPointer = false;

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

if (profilePictureInput) {
  profilePictureInput.addEventListener("change", () => {
    const file = profilePictureInput.files?.[0];
    if (!file || !file.type.startsWith("image/")) return;

    const previewUrl = URL.createObjectURL(file);
    const existingPreview = profileAvatarTrigger?.querySelector("img");
    if (existingPreview) {
      existingPreview.src = previewUrl;
    } else if (profileAvatarTrigger) {
      const image = document.createElement("img");
      image.src = previewUrl;
      image.alt = "Profile picture preview";
      profileAvatarTrigger.prepend(image);
      profileAvatarTrigger.querySelector("span:not(.profile-picture-camera)")?.remove();
    }

    profilePictureForm?.requestSubmit();
  });
}
