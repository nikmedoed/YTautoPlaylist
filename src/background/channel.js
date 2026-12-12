// Broadcasts background state and collection progress to extension pages. Contains safe runtime send wrappers for popup/listeners that may not be open.
import { buildPresentationState, getPresentationState } from "../store/index.js";
import { MESSAGE_SOURCE } from "./constants.js";

async function safeSendMessage(payload) {
  try {
    await chrome.runtime.sendMessage(payload);
  } catch (err) {
    if (
      !err ||
      typeof err.message !== "string" ||
      !/receiving end/i.test(err.message)
    ) {
      console.warn("Runtime message failed", err);
    }
  }
}

export async function notifyState(stateInput = null) {
  const presentation = stateInput
    ? buildPresentationState(stateInput)
    : await getPresentationState();
  await safeSendMessage({
    source: MESSAGE_SOURCE,
    type: "playlist:stateUpdated",
    state: presentation,
  });
  return presentation;
}

// runtime.sendMessage reaches extension pages. YouTube content scripts need
// a tab message when a remote change arrives without a local UI action.
export async function notifySyncedState() {
  const state = await notifyState();
  if (!chrome.tabs?.query) return;
  const tabs = await chrome.tabs.query({ url: "https://www.youtube.com/*" });
  await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, {
    source: MESSAGE_SOURCE, type: "playlist:stateUpdated", state,
  })));
}

export function sendCollectionProgress(event) {
  if (!event || typeof event !== "object") return;
  void safeSendMessage({
    source: MESSAGE_SOURCE,
    type: "playlist:collectProgress",
    event,
  });
}
