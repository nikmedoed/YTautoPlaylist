// Store actions for queue contents. Contains add, remove, reorder, move, postpone, watch, and next-entry operations.
import {
  getState,
  ensureListExists,
  sanitizeEntry,
  sanitizeState,
  applyVideoProgress,
  DEFAULT_LIST_ID,
} from "../state/index.js";
import {
  adjustIndexAfterRemoval,
  appendDeletedHistory,
  appendHistory,
  appendQueueRemoval,
  bumpListRevision,
  findVideo,
  markListEmpty,
  rememberAutoCollectSeenIds,
  resolveList,
  withState,
} from "./core.js";

export async function addVideos(entries = [], listId = null) {
  return (await appendVideos(entries, listId)).state;
}

// Count only entries inserted by this mutation, even during concurrent edits.
export async function appendVideos(entries, listId, { skipSeen = false } = {}) {
  if (!Array.isArray(entries) || !entries.length) {
    return { state: await getState(), added: 0 };
  }
  let added = 0;
  const state = await withState((state) => {
    const list = resolveList(state, listId);
    const existingIds = new Set(list.queue.map((item) => item.id));
    if (skipSeen && list.id === DEFAULT_LIST_ID) {
      for (const id of state.autoCollect.seenIds) existingIds.add(id);
      for (const removal of state.queueRemovals) {
        if (!removal.listId || removal.listId === list.id) existingIds.add(removal.id);
      }
    }
    const incoming = [];
    for (const entry of entries) {
      try {
        const sanitized = sanitizeEntry(entry);
        if (!existingIds.has(sanitized.id)) {
          existingIds.add(sanitized.id);
          incoming.push(sanitized);
        }
      } catch {
        // skip invalid entry
      }
    }
    if (!incoming.length) {
      return state;
    }
    added = incoming.length;
    list.queue = list.queue.concat(incoming);
    if (list.id === DEFAULT_LIST_ID) {
      rememberAutoCollectSeenIds(
        state,
        incoming.map((entry) => entry.id)
      );
    }
    bumpListRevision(list);
    if (list.currentIndex === null && list.queue.length) {
      list.currentIndex = 0;
    }
    return state;
  });
  return { state, added };
}

export async function removeVideos(videoIds, { listId = null } = {}) {
  const ids = Array.isArray(videoIds) ? videoIds : [videoIds];
  const uniqueIds = Array.from(
    new Set(
      ids
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .filter((id) => id.length > 0)
    )
  );
  if (!uniqueIds.length) {
    return getState();
  }
  return withState((state) => {
    const targets = listId
      ? [resolveList(state, listId, { fallback: false })].filter(Boolean)
      : Object.values(state.lists);
    if (!targets.length) {
      return state;
    }
    const idSet = new Set(uniqueIds);
    let removedAny = false;
    const emptied = [];
    for (const list of targets) {
      if (!list || !Array.isArray(list.queue) || !list.queue.length) {
        continue;
      }
      let removedFromList = false;
      for (let index = list.queue.length - 1; index >= 0; index -= 1) {
        const entry = list.queue[index];
        if (!entry || !idSet.has(entry.id)) {
          continue;
        }
        if (list.id === DEFAULT_LIST_ID) {
          rememberAutoCollectSeenIds(state, [entry.id]);
        }
        appendDeletedHistory(state, entry, list.id);
        list.queue.splice(index, 1);
        adjustIndexAfterRemoval(list, index);
        removedAny = true;
        removedFromList = true;
        if (state.currentListId === list.id && state.currentVideoId === entry.id) {
          state.currentVideoId = null;
        }
      }
      if (!removedFromList) {
        continue;
      }
      bumpListRevision(list);
      if (list.id !== DEFAULT_LIST_ID && !list.queue.length) {
        emptied.push(list);
      }
    }
    if (!removedAny) {
      return state;
    }
    emptied.forEach((list) => {
      markListEmpty(state, list);
    });
    state.history = state.history.filter((item) => !idSet.has(item.id));
    return state;
  });
}

async function recordWatchedVideo(videoId, listId, playbackTabId) {
  let finished = false;
  const state = await withState((state) => {
    if (
      playbackTabId !== undefined &&
      state.currentTabId !== playbackTabId &&
      (state.currentTabId !== null || state.currentVideoId !== videoId)
    ) return state;
    const located = findVideo(state, videoId, {
      preferListId: playbackTabId === undefined ? listId : state.currentListId,
    });
    if (!located || (listId && located.list.id !== listId)) {
      return state;
    }
    const { list, index } = located;
    if (index < 0) {
      return state;
    }
    const entry = list.queue[index];
    const watchedAt = Date.now();
    if (list.id === DEFAULT_LIST_ID && entry?.id) {
      rememberAutoCollectSeenIds(state, [entry.id]);
    }
    appendHistory(state, entry, list.id, { watchedAt });
    applyVideoProgress(state, videoId, 100, { timestamp: watchedAt });
    const shouldRemove = list.id === DEFAULT_LIST_ID || !list.freeze;
    const isCurrent = playbackTabId !== undefined ||
      (state.currentListId === list.id && state.currentVideoId === videoId);
    const nextEntry = list.queue[index + 1];
    let listChanged = false;
    if (shouldRemove) {
      appendQueueRemoval(state, entry, list.id, { removedAt: watchedAt, kind: "watched" });
      list.queue.splice(index, 1);
      adjustIndexAfterRemoval(list, index);
      listChanged = true;
    }
    if (isCurrent) {
      state.currentListId = list.id;
      state.currentVideoId = nextEntry?.id ?? null;
      if (nextEntry) list.currentIndex = shouldRemove ? index : index + 1;
    }
    if (list.id !== DEFAULT_LIST_ID && !list.queue.length) {
      markListEmpty(state, list);
    }
    if (listChanged) {
      bumpListRevision(list);
    }
    finished = true;
    return state;
  });
  return { state, finished };
}

export async function markVideoWatched(videoId, { listId = null } = {}) {
  if (!videoId) return getState();
  const { state } = await recordWatchedVideo(videoId, listId);
  return state;
}

// A confirmed deletion is recoverable from Deleted, never recorded as watched.
export async function removeMissingPlaybackVideo(videoId, tabId, listId) {
  let finished = false;
  const state = await withState(state => {
    if (!Number.isInteger(tabId) || state.currentTabId !== tabId ||
        state.currentVideoId !== videoId || state.currentListId !== listId) return state;
    const list = state.lists[listId];
    if (!list || list.freeze) return state;
    const index = list.queue.findIndex(entry => entry.id === videoId);
    if (index < 0) return state;
    const [entry] = list.queue.splice(index, 1);
    appendDeletedHistory(state, entry, listId, { reason: "missing" });
    if (listId === DEFAULT_LIST_ID) rememberAutoCollectSeenIds(state, [videoId]);
    adjustIndexAfterRemoval(list, index);
    state.currentVideoId = list.queue[index]?.id ?? null;
    if (state.currentVideoId) list.currentIndex = index;
    if (!list.queue.length && listId !== DEFAULT_LIST_ID) markListEmpty(state, list);
    bumpListRevision(list);
    finished = true;
    return state;
  });
  return { state, finished };
}

export async function finishPlaybackVideo(videoId, tabId) {
  return recordWatchedVideo(videoId, null, tabId);
}

function postponeVideoInState(state, videoId, listId = null) {
  const located = findVideo(state, videoId, { preferListId: listId });
  if (!located || (listId && located.list.id !== listId)) {
    return state;
  }
  const { list, index } = located;
  if (index < 0 || list.queue.length <= 1 || list.freeze) {
    return state;
  }
  const [entry] = list.queue.splice(index, 1);
  if (!entry) {
    return state;
  }
  const wasCurrentVideo =
    list.currentIndex === index &&
    state.currentListId === list.id &&
    state.currentVideoId === videoId;
  adjustIndexAfterRemoval(list, index);
  list.queue.push(entry);
  if (list.id === DEFAULT_LIST_ID) {
    rememberAutoCollectSeenIds(state, [entry.id]);
  }
  bumpListRevision(list);
  if (list.currentIndex === null && list.queue.length) {
    list.currentIndex = 0;
  }
  if (wasCurrentVideo) {
    const nextEntry =
      list.currentIndex !== null ? list.queue[list.currentIndex] : null;
    state.currentVideoId = nextEntry ? nextEntry.id : null;
    state.currentListId = nextEntry ? list.id : state.currentListId;
  }
  return state;
}

export async function postponeVideo(videoId, { listId = null } = {}) {
  if (!videoId) return getState();
  return withState((state) => postponeVideoInState(state, videoId, listId));
}

export async function postponeVideos(videoIds, { listId = null } = {}) {
  if (!Array.isArray(videoIds) || !videoIds.length) return getState();
  return withState((state) => {
    const list = resolveList(state, listId);
    if (list.freeze || list.queue.length <= 1) return state;
    const selectedIds = new Set(videoIds.filter(Boolean));
    const orderedIds = list.queue
      .map((entry) => entry?.id)
      .filter((id) => id && selectedIds.has(id));
    orderedIds.forEach((videoId) => postponeVideoInState(state, videoId, list.id));
    return state;
  });
}

export async function getNextQueueEntry(stateInput = null) {
  const state = stateInput ? sanitizeState(stateInput) : await getState();
  const list = state.currentListId ? state.lists[state.currentListId] : null;
  if (!list || list.currentIndex === null) return null;
  const nextIndex = list.currentIndex + 1;
  if (nextIndex >= list.queue.length) return null;
  return list.queue[nextIndex];
}

export async function reorderQueue(videoId, targetIndex, listId = null) {
  if (!videoId || !Number.isInteger(targetIndex)) {
    return getState();
  }
  return withState((state) => {
    const list = resolveList(state, listId);
    const fromIndex = list.queue.findIndex((item) => item.id === videoId);
    if (fromIndex === -1) return state;
    const toIndex = Math.max(0, Math.min(list.queue.length - 1, targetIndex));
    if (fromIndex === toIndex) return state;
    const [entry] = list.queue.splice(fromIndex, 1);
    list.queue.splice(toIndex, 0, entry);
    if (list.currentIndex === fromIndex) {
      list.currentIndex = toIndex;
    } else if (fromIndex < list.currentIndex && toIndex >= list.currentIndex) {
      list.currentIndex -= 1;
    } else if (fromIndex > list.currentIndex && toIndex <= list.currentIndex) {
      list.currentIndex += 1;
    }
    bumpListRevision(list);
    return state;
  });
}

function moveVideoInState(state, videoId, targetListId, sourceListId) {
  ensureListExists(state, targetListId);
  const located = findVideo(state, videoId, { preferListId: sourceListId });
  if (sourceListId && located?.list.id !== sourceListId) return false;
  if (!located) return false;
  const { list, index } = located;
  if (list.id === targetListId) return false;
  const movedAt = Date.now();
  const [entry] = list.queue.splice(index, 1);
  appendQueueRemoval(state, entry, list.id, { removedAt: movedAt, kind: "moved" });
  adjustIndexAfterRemoval(list, index);
  bumpListRevision(list);
  if (list.id !== DEFAULT_LIST_ID && !list.queue.length) {
    markListEmpty(state, list);
  }
  const target = state.lists[targetListId];
  const existingIdx = target.queue.findIndex((item) => item.id === videoId);
  if (existingIdx !== -1) {
    target.queue.splice(existingIdx, 1);
    adjustIndexAfterRemoval(target, existingIdx);
    bumpListRevision(target);
  }
  if (list.id === DEFAULT_LIST_ID || target.id === DEFAULT_LIST_ID) {
    rememberAutoCollectSeenIds(state, [entry.id]);
  }
  target.queue.push({ ...entry, addedAt: movedAt });
  bumpListRevision(target);
  if (target.currentIndex === null) {
    target.currentIndex = 0;
  }
  if (state.currentListId === list.id && state.currentVideoId === videoId) {
    state.currentVideoId = null;
  }
  return true;
}

export function moveVideoToList(videoId, targetListId, sourceListId = null) {
  return moveVideosToList([videoId], targetListId, sourceListId);
}

// Moves several videos in one state transaction instead of reloading and
// persisting chrome.storage once per id.
export async function moveVideosToList(videoIds, targetListId, sourceListId = null) {
  const ids = Array.isArray(videoIds) ? videoIds : [videoIds];
  if (!ids.length || !targetListId) return getState();
  return withState((state) => {
    for (const videoId of ids) {
      if (typeof videoId === "string" && videoId) {
        moveVideoInState(state, videoId, targetListId, sourceListId);
      }
    }
    return state;
  });
}
