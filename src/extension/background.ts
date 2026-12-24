chrome.runtime.onInstalled.addListener(() => {
  // Service worker ready; content scripts run declaratively on pages and
  // are also injected on demand from the popup for already-open tabs.
});
