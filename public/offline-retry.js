(() => {
  const retryButton = document.getElementById('offline-retry-button');
  if (retryButton) {
    retryButton.addEventListener('click', event => {
      event.preventDefault();
      window.location.reload();
    });
  }

  // Auto-retry when connectivity returns.
  window.addEventListener('online', () => {
    window.location.reload();
  });
})();
