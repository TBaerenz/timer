async function sendSpawnWithRetry(tabId: number): Promise<void> {
  const delays = [0, 80, 180, 350];
  let injected = false;

  for (const delay of delays) {
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'MINITIMER_ADD_TIMER' });
      return;
    } catch {
      if (!injected) {
        injected = true;
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js'],
          });
        } catch {
          return;
        }
      }
    }
  }
}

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

  await sendSpawnWithRetry(tab.id);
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
