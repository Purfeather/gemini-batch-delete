'use strict';

chrome.action.onClicked.addListener(async (tab) => {
  const tabId = tab?.id;
  if (!Number.isInteger(tabId) || tabId < 0) return;

  let ok = false;
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'GBD_TOGGLE_SELECT_MODE' });
    ok = response?.ok === true && typeof response.selectMode === 'boolean';
  } catch {
    // An unavailable content script does not tell us the URL or whether a reload is safe.
  }

  const title = ok ? chrome.runtime.getManifest().action.default_title :
    '无法连接。请打开 Gemini 网页，检查扩展的网站访问权限，保存输入后手动刷新并重试。';
  await Promise.allSettled([
    chrome.action.setBadgeText({ tabId, text: ok ? '' : '!' }),
    chrome.action.setTitle({ tabId, title }),
  ]);
});
