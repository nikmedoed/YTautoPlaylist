// Background service worker entrypoint. Routes runtime messages to background handlers and clears playback tab ownership when tabs close.
import { MESSAGE_SOURCE } from "./background/constants.js";
import {
  flushPendingAccountSync,
  refreshRemoteAccountSync,
} from "./background/accountSync.js";
import { messageHandlers } from "./background/messages.js";
import { notifyState } from "./background/channel.js";
import {
  clearCurrentTab,
  configurePlaylistSyncAccess,
  importRemoteSettingsSync,
  isSettingsSyncStorageChange,
  SYNC_ALARM_NAME,
  SETTINGS_SYNC_ALARM_NAME,
  SYNC_REFRESH_ALARM_NAME,
} from "./store/index.js";

configurePlaylistSyncAccess();
function refreshAccount() {
  refreshRemoteAccountSync()
    .catch(err => console.debug("Drive refresh skipped", err))
    .finally(() => flushPendingAccountSync())
    .catch(err => console.error("Account sync flush failed", err));
}

refreshAccount();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }
  if (message.source === MESSAGE_SOURCE) {
    return false;
  }
  const handler = messageHandlers[message.type];
  if (!handler) {
    return false;
  }
  Promise.resolve(handler(message, sender))
    .then((result) => sendResponse(result))
    .catch((err) => {
      console.error("Message handler failed", message.type, err);
      sendResponse({
        error: err && err.message ? err.message : String(err),
      });
    });
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearCurrentTab(tabId).then(() => notifyState());
});

if (chrome.alarms?.onAlarm) {
  chrome.alarms.get(SYNC_REFRESH_ALARM_NAME).then(alarm => {
    if (!alarm) return chrome.alarms.create(SYNC_REFRESH_ALARM_NAME, { periodInMinutes: 1 });
  }).catch(err => console.error("Cannot schedule Drive refresh", err));
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === SYNC_REFRESH_ALARM_NAME) {
      refreshAccount();
      return;
    }
    if (![SYNC_ALARM_NAME, SETTINGS_SYNC_ALARM_NAME].includes(alarm?.name)) {
      return;
    }
    flushPendingAccountSync().catch((err) => {
      console.error("Account sync flush failed", err);
    });
  });
}

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "sync") {
    return;
  }
  const tasks = [];
  if (isSettingsSyncStorageChange(changes)) {
    tasks.push(importRemoteSettingsSync());
  }
  if (!tasks.length) {
    return;
  }
  Promise.all(tasks).catch((err) => {
    console.error("Account sync import failed", err);
  });
});
