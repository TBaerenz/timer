async function sendSpawnToActiveTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const url = tab.url ?? '';
  if (
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  ) {
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'MINITIMER_ADD_TIMER' });
  } catch {
    // Content script wasn't loaded on an already-open tab; inject and retry.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js'],
      });
      await new Promise((r) => setTimeout(r, 80));
      await chrome.tabs.sendMessage(tab.id, { type: 'MINITIMER_ADD_TIMER' });
    } catch {
      // Tab does not allow scripting; ignore gracefully.
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  // Service worker ready; content scripts run declaratively on pages and
  // are also injected on demand via popup or keyboard command.
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'spawn-timer') {
    void sendSpawnToActiveTab();
  }
});
