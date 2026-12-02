const checkInInput = document.getElementById("checkIn");
const checkOutInput = document.getElementById("checkOut");
const defaultCheckOutMin = checkOutInput?.min;

if (checkInInput && checkOutInput) {
  checkInInput.addEventListener("change", () => {
    checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    if (checkOutInput.value && checkOutInput.value <= checkInInput.value) {
      checkOutInput.value = "";
    }
  });
}
