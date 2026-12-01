document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".flash-message").forEach((message) => {
    window.setTimeout(() => {
      if (window.bootstrap?.Alert) {
        bootstrap.Alert.getOrCreateInstance(message).close();
      } else {
        message.remove();
      }
    }, 3000);
  });
});
