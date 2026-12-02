const profilePictureInput = document.getElementById("profilePicture");
const profilePicturePreview = document.querySelector(".profile-picture-label img");

if (profilePictureInput) {
  profilePictureInput.addEventListener("change", () => {
    const file = profilePictureInput.files?.[0];
    if (!file || !file.type.startsWith("image/")) return;

    const previewUrl = URL.createObjectURL(file);
    if (profilePicturePreview) {
      profilePicturePreview.src = previewUrl;
    } else {
      const image = document.createElement("img");
      image.src = previewUrl;
      image.alt = "Profile picture preview";
      document.querySelector(".profile-picture-label")?.prepend(image);
      document.querySelector(".profile-picture-label span:not(.profile-picture-camera)")?.remove();
    }
  });
}
