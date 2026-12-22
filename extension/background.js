// Clicking the toolbar icon opens Tread Sync, or switches to its tab if it is already open.
// Recording runs in that tab: Web Bluetooth is not available to service workers.
chrome.action.onClicked.addListener(async () => {
  const [open] = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  if (open) {
    await chrome.tabs.update(open.tabId, { active: true });
    await chrome.windows.update(open.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: "app.html" });
  }
});
