// Background playback coordinator. Contains tab selection, YouTube navigation, queue advancement, history playback, and postpone behavior.
import {
  buildPresentationState,
  finishPlaybackVideo,
  removeMissingPlaybackVideo,
  getPresentationState,
  getState,
  markVideoWatched,
  postponeVideo,
  playHistoryEntry,
  setCurrentTab,
  setCurrentVideo,
} from "../store/index.js";
import { parseVideoId } from "../utils.js";
import { notifyState } from "./channel.js";
import { dispatchNotifications, ensureDefaultQueueFilled } from "./collectionSync.js";

function buildWatchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function youtubeTabUrl(tab) {
  try {
    const url = new URL(tab?.pendingUrl || tab?.url);
    const host = url.hostname;
    if (host === "youtu.be" || host === "www.youtu.be" ||
        host === "youtube.com" || host.endsWith(".youtube.com")) return url.href;
  } catch {
    // A discarded or closed tab may have no URL.
  }
  return null;
}

async function reuseVideoTab(tab, videoId, activate) {
  const url = youtubeTabUrl(tab);
  if (!url) return null;
  try {
    if (parseVideoId(url) === videoId) {
      return activate ? await chrome.tabs.update(tab.id, { active: true }) : tab;
    }
    return await chrome.tabs.update(tab.id, { url: buildWatchUrl(videoId), active: activate });
  } catch (err) {
    console.warn("Failed to reuse YouTube tab", err);
    return null;
  }
}

async function ensureTab(tabId) {
  if (typeof tabId !== "number" || !Number.isInteger(tabId)) return null;
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

function findVideoLocation(state, videoId) {
  if (!state || !videoId || !state.lists) {
    return null;
  }
  for (const [listId, list] of Object.entries(state.lists)) {
    const queue = Array.isArray(list?.queue) ? list.queue : [];
    const index = queue.findIndex((entry) => entry?.id === videoId);
    if (index !== -1) {
      return { listId, index };
    }
  }
  return null;
}

// Opens or reuses a YouTube tab, records playback ownership, and avoids
// navigating when the chosen tab is already on the requested video.
async function openVideo(videoId, options = {}) {
  const stateHint = options.stateHint || null;
  const forceNewTab = Boolean(options.forceNewTab);
  const activate = options.activate !== false;
  const url = buildWatchUrl(videoId);
  let targetTab = null;
  if (!forceNewTab) {
    const preferred = [];
    if (typeof options.tabId === "number") preferred.push(options.tabId);
    if (
      stateHint &&
      typeof stateHint.currentTabId === "number" &&
      !preferred.includes(stateHint.currentTabId)
    ) {
      preferred.push(stateHint.currentTabId);
    }
    for (const id of preferred) {
      targetTab = await reuseVideoTab(await ensureTab(id), videoId, activate);
      if (targetTab) break;
    }
  }
  if (!targetTab && !forceNewTab) {
    try {
      const [activeTab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      targetTab = await reuseVideoTab(activeTab, videoId, activate);
    } catch (err) {
      console.warn("Failed to query active tab", err);
    }
  }
  if (!targetTab) {
    targetTab = await chrome.tabs.create({ url, active: activate });
  }
  if (activate && targetTab?.windowId) {
    try {
      await chrome.windows.update(targetTab.windowId, { focused: true });
    } catch (err) {
      console.warn("Failed to focus window", err);
    }
  }
  await setCurrentTab(targetTab.id);
  return targetTab;
}

async function selectPreviousFromQueue(stateHint = null) {
  const workingState = stateHint || (await getState());
  if (!workingState || typeof workingState !== "object") {
    return null;
  }
  const lists = workingState.lists || {};
  const candidateIds = [];
  if (workingState.currentListId && lists[workingState.currentListId]) {
    candidateIds.push(workingState.currentListId);
  }
  for (const id of Object.keys(lists)) {
    if (!candidateIds.includes(id)) {
      candidateIds.push(id);
    }
  }
  for (const id of candidateIds) {
    const list = lists[id];
    if (!list || !Array.isArray(list.queue) || list.queue.length === 0) {
      continue;
    }
    let currentIndex =
      typeof list.currentIndex === "number" &&
      list.currentIndex >= 0 &&
      list.currentIndex < list.queue.length
        ? list.currentIndex
        : null;
    if (currentIndex === null && workingState.currentVideoId) {
      const locatedIndex = list.queue.findIndex(
        (entry) => entry?.id === workingState.currentVideoId
      );
      if (locatedIndex !== -1) {
        currentIndex = locatedIndex;
      }
    }
    if (currentIndex === null || currentIndex <= 0) {
      continue;
    }
    const previousEntry = list.queue[currentIndex - 1];
    if (!previousEntry || !previousEntry.id) {
      continue;
    }
    await setCurrentVideo(previousEntry.id, list.id);
    return previousEntry.id;
  }
  return null;
}

export async function playVideo(videoId, options = {}) {
  let workingState = options.stateHint || null;
  if (options.ensureCurrent !== false) {
    workingState = await setCurrentVideo(videoId);
  } else if (!workingState) {
    workingState = await getState();
  }
  await openVideo(videoId, {
    tabId: options.tabId,
    stateHint: workingState,
    forceNewTab: options.forceNewTab,
    activate: options.activate,
  });
  await notifyState();
  return workingState ? workingState : await getState();
}

const pendingAdvances = new Map();

export function advanceToNext(options = {}) {
  const key = `${options.fromVideoEnd ? "end" : "next"}:${options.tabId ?? ""}:${options.videoId ?? ""}`;
  const existing = pendingAdvances.get(key);
  if (existing) return existing;
  const work = options.fromVideoEnd ? advanceAfterVideoEnd(options) : advanceVideo(options);
  const advance = work.finally(() => pendingAdvances.delete(key));
  pendingAdvances.set(key, advance);
  return advance;
}

async function advanceAfterVideoEnd({ tabId, videoId, missingFromList }) {
  const tab = await ensureTab(tabId);
  if (!tab || parseVideoId(youtubeTabUrl(tab)) !== videoId) {
    return { handled: false, reason: "STALE_VIDEO_END" };
  }
  const { state, finished } = missingFromList
    ? await removeMissingPlaybackVideo(videoId, tabId, missingFromList)
    : await finishPlaybackVideo(videoId, tabId);
  if (!finished) return { handled: false, reason: "STALE_VIDEO_END" };
  void notifyState();
  dispatchNotifications().catch((err) => console.warn("Failed to dispatch notifications", err));
  const nextVideoId = state.currentVideoId;
  if (nextVideoId) {
    ensureDefaultQueueFilled().catch((err) => {
      console.error("Auto collection after advancing failed", err);
    });
  }
  const response = { handled: Boolean(nextVideoId), nextVideoId, state: buildPresentationState(state) };
  if (!nextVideoId) return response;

  // The player can be replaced before the message response reaches the page.
  // Recheck ownership and pending manual navigation after the store write.
  const [latest, source] = await Promise.all([getState(), ensureTab(tabId)]);
  if (!source || parseVideoId(youtubeTabUrl(source)) !== videoId ||
      latest.currentVideoId !== nextVideoId || latest.currentListId !== state.currentListId ||
      (latest.currentTabId !== null && latest.currentTabId !== tabId)) {
    return { handled: false, reason: "STALE_VIDEO_END" };
  }
  try {
    await chrome.tabs.update(tabId, { url: buildWatchUrl(nextVideoId) });
    response.navigated = true;
  } catch (error) {
    // Let the original page navigate if Chrome rejected the tab update.
    console.warn("Failed to advance playback tab", error);
  }
  return response;
}

async function advanceVideo(options) {
  const before = await getState();
  const requestedId = options.videoId || null;
  const currentId = before.currentVideoId || null;
  let targetId = currentId || requestedId;
  let listId = before.currentListId || null;
  if (requestedId && requestedId !== currentId) {
    const requestedLocation = findVideoLocation(before, requestedId);
    if (!requestedLocation) {
      return {
        handled: false,
        reason: "VIDEO_MISMATCH",
        state: await getPresentationState(),
      };
    } else {
      await setCurrentVideo(requestedId, requestedLocation.listId);
      targetId = requestedId;
      listId = requestedLocation.listId;
    }
  }

  if (!targetId) {
    const presentation = await getPresentationState();
    return { handled: false, state: presentation };
  }

  const currentLocation = findVideoLocation(before, targetId);
  if (!currentLocation) {
    return {
      handled: false,
      reason: "TARGET_NOT_IN_QUEUE",
      state: await getPresentationState(),
    };
  }
  if (!listId) {
    listId = currentLocation.listId;
  }

  const after = await markVideoWatched(targetId, { listId });
  const nextId = after.currentVideoId;
  const hasNext = Boolean(nextId && nextId !== targetId);
  if (hasNext) {
    await playVideo(nextId, {
      tabId: options.tabId ?? before.currentTabId,
      stateHint: after,
      ensureCurrent: false,
    });
  } else {
    await notifyState(after);
  }
  await dispatchNotifications();
  if (!hasNext) {
    return { handled: false, state: buildPresentationState(after) };
  }
  ensureDefaultQueueFilled().catch((err) => {
    console.error("Auto collection after advancing failed", err);
  });
  return { handled: true, state: await getPresentationState() };
}

export async function playFromHistory(options = {}) {
  const initialState = await getState();
  const hasHistory = Array.isArray(initialState?.history)
    ? initialState.history.length > 0
    : false;
  if (hasHistory || options.target) {
    const restored = await playHistoryEntry(options.position || 0, {
      target: options.target,
      placement: options.placement || "front",
    });
    if (options.target && (restored.currentVideoId !== options.target.id ||
        restored.currentListId !== options.target.listId)) return { handled: false, state: await getPresentationState() };
  } else {
    const fallbackId = await selectPreviousFromQueue(initialState);
    if (!fallbackId) {
      const presentation = await getPresentationState();
      return { handled: false, state: presentation };
    }
  }
  await notifyState();
  await dispatchNotifications();
  const presentation = await getPresentationState();
  if (!presentation.currentVideoId) {
    return { handled: false, state: presentation };
  }
  await playVideo(presentation.currentVideoId, {
    tabId: options.tabId,
    ensureCurrent: false,
  });
  const finalPresentation = await getPresentationState();
  return { handled: true, state: finalPresentation };
}

export async function postponeCurrent(options = {}) {
  const requestedId = options.videoId || null;
  let workingState = await getState();

  if (requestedId && workingState.currentVideoId !== requestedId) {
    const updated = await setCurrentVideo(requestedId);
    workingState = updated || (await getState());
    if (workingState.currentVideoId !== requestedId) {
      const presentation = await getPresentationState();
      return { handled: false, state: presentation };
    }
  }

  if (
    typeof options.tabId === "number" &&
    workingState.currentTabId !== options.tabId
  ) {
    workingState = await setCurrentTab(options.tabId);
  }

  const targetId = requestedId || workingState.currentVideoId;
  if (!targetId) {
    const presentation = await getPresentationState();
    return { handled: false, state: presentation };
  }

  const currentList =
    workingState?.currentListId && workingState?.lists
      ? workingState.lists[workingState.currentListId]
      : null;
  if (currentList?.freeze) {
    const presentation = await getPresentationState();
    return { handled: false, state: presentation };
  }

  const previousCurrentId = workingState.currentVideoId;
  await postponeVideo(targetId, { listId: workingState.currentListId });
  await notifyState();
  await dispatchNotifications();
  ensureDefaultQueueFilled().catch((err) => {
    console.error("Auto collection after postponing failed", err);
  });
  const afterPresentation = await getPresentationState();
  const nextId = afterPresentation.currentVideoId;
  if (!nextId || nextId === previousCurrentId) {
    return { handled: false, state: afterPresentation };
  }
  await playVideo(nextId, {
    tabId:
      typeof options.tabId === "number"
        ? options.tabId
        : workingState.currentTabId,
    ensureCurrent: false,
  });
  const finalPresentation = await getPresentationState();
  return { handled: true, state: finalPresentation };
}
