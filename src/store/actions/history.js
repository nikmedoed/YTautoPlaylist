// Store actions for playback and deletion history. Contains restore, previous-video selection, and history limit behavior.
import { sanitizeEntry, DEFAULT_LIST_ID } from "../state/index.js";
import {
  adjustIndexAfterRemoval,
  bumpListRevision,
  ensureDeletedHistory,
  rememberAutoCollectSeenIds,
  resolveList,
  withState,
} from "./core.js";

export async function playHistoryEntry(position = 0, options = {}) {
  const placement = options.placement || "front";
  return withState((state) => {
    if (options.target) {
      const target = options.target;
      const found = queueHistory(state, target.listId).find(item =>
        item.kind === "watched" && item.id === target.id && item.watchedAt === target.watchedAt);
      if (!found) return state;
      const index = state.history.findIndex(item => item.id === found.id &&
        (item.listId || DEFAULT_LIST_ID) === found.listId);
      if (index < 0) state.history.unshift(found);
      position = Math.max(index, 0);
    }
    if (!state.history.length) {
      return state;
    }
    const idx = Math.min(
      Math.max(Number(position) || 0, 0),
      state.history.length - 1
    );
    const [entry] = state.history.splice(idx, 1);
    if (!entry) return state;
    const preferredListId =
      entry.listId && state.lists[entry.listId] ? entry.listId : null;
    const list = resolveList(state, preferredListId);
    const revived = sanitizeEntry({ ...entry, addedAt: Date.now() });
    const existingIndex = list.queue.findIndex(
      (item) => item.id === revived.id
    );
    if (existingIndex !== -1) {
      list.queue.splice(existingIndex, 1);
      adjustIndexAfterRemoval(list, existingIndex);
    }
    let insertIndex = 0;
    if (placement === "beforeCurrent") {
      insertIndex =
        list.currentIndex !== null ? Math.max(list.currentIndex, 0) : 0;
    } else if (placement === "end") {
      insertIndex = list.queue.length;
    }
    list.queue.splice(insertIndex, 0, revived);
    if (list.id === DEFAULT_LIST_ID) {
      rememberAutoCollectSeenIds(state, [revived.id]);
    }
    list.currentIndex = insertIndex;
    state.currentListId = list.id;
    state.currentVideoId = revived.id;
    bumpListRevision(list);
    return state;
  });
}

export async function restoreDeletedEntry(position = 0) {
  return withState((state) => {
    const history = ensureDeletedHistory(state);
    if (!history.length) {
      return state;
    }
    const idx = Math.min(Math.max(Number(position) || 0, 0), history.length - 1);
    const [entry] = history.splice(idx, 1);
    if (!entry) {
      return state;
    }
    const preferredListId =
      entry.listId && state.lists[entry.listId] ? entry.listId : null;
    const list = resolveList(state, preferredListId);
    const revived = sanitizeEntry({ ...entry, addedAt: Date.now() });
    const existingIndex = list.queue.findIndex((item) => item.id === revived.id);
    if (existingIndex !== -1) {
      list.queue.splice(existingIndex, 1);
      adjustIndexAfterRemoval(list, existingIndex);
    }
    list.queue.push(revived);
    if (list.id === DEFAULT_LIST_ID) {
      rememberAutoCollectSeenIds(state, [revived.id]);
    }
    bumpListRevision(list);
    if (list.currentIndex === null) {
      list.currentIndex = 0;
    }
    return state;
  });
}

// One latest event per video and list. Old sync markers have no cause.
// Never infer deletion merely from absence in a queue.
export function queueHistory(state, onlyList = null) {
  const queued = new Map(Object.values(state.lists)
    .filter(list => !onlyList || list.id === onlyList)
    .map(list => [list.id, new Set(list.queue.map(item => item.id))]));
  const events = new Map();
  function add(item, kind, time) {
    const listId = item.listId || DEFAULT_LIST_ID;
    if (queued.get(listId)?.has(item.id) !== false) return;
    const key = listId + "\0" + item.id;
    const prior = events.get(key);
    if (prior && prior.timestamp > time) return;
    events.set(key, { id: item.id, listId, kind, timestamp: time,
      name: state.lists[listId].name, title: item.title || prior?.title || "",
      channelTitle: item.channelTitle || prior?.channelTitle || "",
      thumbnail: item.thumbnail || prior?.thumbnail || "https://i.ytimg.com/vi/" + item.id + "/mqdefault.jpg",
      ...(kind === "watched" ? { watchedAt: time } : { removedAt: time, deletedAt: time }) });
  }
  for (const item of state.queueRemovals) {
    if (!item.listId) continue;
    const progress = state.videoProgress[item.id];
    const matched = progress?.percent === 100 && progress.updatedAt === item.removedAt;
    add(item, item.kind || (matched ? "watched" : "legacy"), item.removedAt);
  }
  for (const item of state.history) add(item, "watched", item.watchedAt);
  for (const item of state.deletedHistory) {
    add(item, item.reason === "watched" ? "watched" : "deleted", item.deletedAt);
  }
  return [...events.values()].filter(item => item.kind !== "moved")
    .sort((a, b) => b.timestamp - a.timestamp);
}

export function watchedEntries(state) {
  return queueHistory(state).filter(item => item.kind === "watched");
}

export function removalCandidates(state) {
  return queueHistory(state).map(item => ({ ...item, removedAt: item.timestamp }));
}

// Revalidate the exact removal inside the serialized write. A later deletion
// of the same video must not be undone by a stale popup.
export async function restoreWithoutPlaying(selected, metadata = [], recent = false, watched = false) {
  const key = item => JSON.stringify([item.listId || DEFAULT_LIST_ID, item.id, watched ? item.watchedAt : item.removedAt]);
  const wanted = new Set(selected.map(key));
  const details = new Map(metadata.map(item => [item.id, item]));
  return withState(state => {
    const candidates = recent || watched ? watchedEntries(state) : removalCandidates(state);
    const changed = new Set();
    for (const item of candidates.filter(entry => wanted.has(key(entry))).reverse()) {
      const list = state.lists[item.listId || DEFAULT_LIST_ID];
      if (!list) continue;
      const matches = entry => entry.id === item.id && entry.listId === item.listId;
      const history = state.history.find(matches);
      const deleted = state.deletedHistory.find(matches);
      if (!list.queue.some(entry => entry.id === item.id)) {
        const addedAt = Math.max(Date.now(), (item.timestamp || 0) + 1,
          (history?.watchedAt || 0) + 1, (deleted?.deletedAt || 0) + 1,
          (state.videoProgress[item.id]?.updatedAt || 0) + 1);
        const entry = sanitizeEntry({ ...(details.get(item.id) || history || deleted || { title: item.title, channelTitle: item.channelTitle, thumbnail: item.thumbnail }),
          id: item.id, addedAt });
        list.queue.push(entry);
        if (list.currentIndex === null) list.currentIndex = 0;
        if (list.id === DEFAULT_LIST_ID) rememberAutoCollectSeenIds(state, [item.id]);
        changed.add(list);
        if (state.videoProgress[item.id]?.percent === 100) delete state.videoProgress[item.id];
      }
      state.history = state.history.filter(entry => !matches(entry));
      if (!watched && !recent) state.deletedHistory = state.deletedHistory.filter(entry => !matches(entry));
    }
    changed.forEach(list => bumpListRevision(list));
    return state;
  });
}
