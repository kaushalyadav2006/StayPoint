document.querySelectorAll(".show-thumbnail").forEach((thumbnail) => {
  thumbnail.addEventListener("click", () => {
    const mainImage = document.getElementById("showMainImage");
    if (!mainImage) return;

    mainImage.src = thumbnail.dataset.imageUrl;
    mainImage.alt = thumbnail.dataset.imageAlt;
    document.querySelectorAll(".show-thumbnail").forEach((item) => item.classList.remove("active"));
    thumbnail.classList.add("active");
  });
});
