'use strict';

const GEMINI_URL = 'https://gemini.google.com/app';

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || typeof tab.id !== 'number') {
    await chrome.tabs.create({ url: GEMINI_URL });
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'GBD_TOGGLE_SELECT_MODE' });
  } catch {
    // Current tab is not gemini.google.com or the content script has not loaded yet.
    if (tab.url && tab.url.startsWith('https://gemini.google.com/')) {
      try {
        await chrome.tabs.reload(tab.id);
      } catch {
        // Ignore reload failures.
      }
    } else {
      await chrome.tabs.create({ url: GEMINI_URL });
    }
  }
});
