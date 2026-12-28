// Background queue message handlers. Contains queue state, add, remove, reorder, postpone, restore, move, and playlist import actions.
import {
  getNextQueueEntry,
  getPresentationState,
  getState,
  QUEUE_REMOVAL_LOG_LIMIT,
  moveAllVideos,
  postponeVideo,
  postponeVideos,
  reorderQueue,
  restoreDeletedEntry,
  removalCandidates,
  watchedEntries,
  queueHistory,
  restoreWithoutPlaying,
  setCurrentList,
} from "../../store/index.js";
import { parsePlaylistId, parseVideoId } from "../../utils.js";
import {
  requestAccountSyncFlush,
  refreshRemoteAccountSync,
} from "../accountSync.js";
import { fetchPlaylistVideoIds, fetchVideoEntries } from "../collector.js";
import {
  addEntries,
  applyMutation,
  handleAddByIds,
  handleMoveVideos,
  handleRemoveVideos,
  mutateAndPresent,
} from "../services.js";

// Queue/list-item message handlers. This table is the Chrome runtime boundary:
// every key is a message type sent by popup or content scripts.
export const queueHandlers = {
  async "playlist:getState"(message, sender) {
    refreshRemoteAccountSync({ force: Boolean(message?.refreshRemote) })
      .catch(err => console.warn("Background remote refresh failed", err));
    requestAccountSyncFlush();
    const presentation = await getPresentationState();
    if (message?.includeQueueOwnership && Number.isInteger(sender?.tab?.id)) {
      presentation.ownsPlaybackQueue = presentation.currentTabId === sender.tab.id;
    }
    return presentation;
  },

  async "playlist:setCurrentList"(message) {
    if (!message?.listId) return getPresentationState();
    return mutateAndPresent(() => setCurrentList(message.listId));
  },

  async "playlist:addByIds"(message, sender) {
    return handleAddByIds(message, sender);
  },

  async "playlist:addPlaylist"(message, sender) {
    // Expands a YouTube playlist URL/id into video ids, then reuses the normal
    // add-by-id path so result counters stay identical.
    const rawId =
      message?.playlistId || message?.id || message?.listId || message?.videoId;
    const playlistId = parsePlaylistId(rawId);
    if (!playlistId) {
      return {
        state: await getPresentationState(),
        requested: 0,
        fetched: 0,
        missing: 0,
        added: 0,
        error: "INVALID_PLAYLIST_ID",
      };
    }
    try {
      const { ids, total } = await fetchPlaylistVideoIds(playlistId, {
        limit: message?.limit,
      });
      if (!Array.isArray(ids) || !ids.length) {
        return {
          state: await getPresentationState(),
          requested: total || 0,
          fetched: 0,
          missing: total || 0,
          added: 0,
        };
      }
      return handleAddByIds({ ...message, videoIds: ids, playlistId }, sender);
    } catch (err) {
      console.warn("Failed to add playlist", playlistId, err);
      return {
        state: await getPresentationState(),
        requested: 0,
        fetched: 0,
        missing: 0,
        added: 0,
        error: err?.message || "PLAYLIST_ADD_FAILED",
      };
    }
  },

  async "playlist:addEntries"(message) {
    const entries = Array.isArray(message.entries) ? message.entries : [];
    return addEntries(entries, message.listId || null, {
      ensureDefault: message?.ensureDefault !== false,
    });
  },

  async "playlist:remove"(message) {
    const ids = Array.isArray(message.videoIds)
      ? message.videoIds
      : [message.videoId];
    return handleRemoveVideos(ids, message.listId || null);
  },

  async "playlist:postponeVideo"(message) {
    const videoId = message?.videoId ? parseVideoId(message.videoId) : null;
    if (!videoId) {
      return getPresentationState();
    }
    return mutateAndPresent(
      () => postponeVideo(videoId, { listId: message.listId || null }),
      { notify: true }
    );
  },

  async "playlist:postponeVideos"(message) {
    const videoIds = Array.isArray(message?.videoIds)
      ? message.videoIds.map(parseVideoId).filter(Boolean)
      : [];
    if (!videoIds.length) {
      return getPresentationState();
    }
    return mutateAndPresent(
      () => postponeVideos(videoIds, { listId: message.listId || null }),
      { notify: true }
    );
  },

  async "playlist:restoreRecent"(message) {
    if (message.target) return mutateAndPresent(() =>
      restoreWithoutPlaying([message.target], [], false, true));
    return mutateAndPresent(() => restoreWithoutPlaying(
      [{ id: message.id, listId: message.listId }], [], true));
  },

  async "playlist:queueHistory"() {
    const state = await getState();
    return { entries: queueHistory(state), currentListId: state.currentListId,
      lists: state.listOrder.map(id => ({ id, name: state.lists[id].name })) };
  },

  async "playlist:watchedHistory"() {
    return { entries: watchedEntries(await getState()) };
  },

  async "playlist:restoreWatched"(message) {
    const selected = message.entries.filter(item => Number.isFinite(item.watchedAt));
    const result = await applyMutation(() => restoreWithoutPlaying(selected, [], false, true));
    const present = selected.filter(item =>
      result.lists[item.listId]?.queue.some(entry => entry.id === item.id)).length;
    return { present };
  },

  async "playlist:removalLog"() {
    return { entries: removalCandidates(await getState()).filter(item => item.kind === "deleted") };
  },

  async "playlist:historyTitles"(message) {
    const ids = message.ids.slice(0, 50).map(parseVideoId).filter(Boolean);
    const items = await fetchVideoEntries(ids).catch(() => []);
    const titles = items.map(({ id, title, channelTitle }) => ({ id, title, channelTitle }));
    // Older removal records have no metadata. Public videos can still be
    // identified when the authenticated Data API is unavailable.
    const missing = ids.filter(id => !titles.some(item => item.id === id && item.title));
    await Promise.all(missing.map(async id => {
      try {
        const url = new URL("https://www.youtube.com/oembed");
        url.searchParams.set("url", "https://www.youtube.com/watch?v=" + id);
        url.searchParams.set("format", "json");
        const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(4000) });
        if (!response.ok) return;
        const info = await response.json();
        if (info.title) titles.push({ id, title: info.title, channelTitle: info.author_name });
      } catch {
        // Unavailable videos still have a thumbnail link and a restore action.
      }
    }));
    return { titles };
  },

  async "playlist:restoreRemovals"(message) {
    const selected = message.entries;
    const metadata = await fetchVideoEntries(selected.map(item => item.id)).catch(() => []);
    const result = await applyMutation(() => restoreWithoutPlaying(selected, metadata));
    const present = selected.filter(item =>
      result.lists[item.listId]?.queue.some(entry => entry.id === item.id)).length;
    return { state: await getPresentationState(), present };
  },

  async "playlist:restoreDeleted"(message) {
    if (message.target) return mutateAndPresent(() => restoreWithoutPlaying([message.target]));
    const position =
      typeof message?.position === "number" && Number.isInteger(message.position)
        ? message.position
        : 0;
    return mutateAndPresent(() => restoreDeletedEntry(position), {
      dispatch: true,
      ensureDefault: true,
    });
  },

  async "playlist:getNext"() {
    const state = await getState();
    return getNextQueueEntry(state);
  },

  async "playlist:getHistoryLimit"() {
    return { limit: QUEUE_REMOVAL_LOG_LIMIT };
  },

  async "playlist:reorder"(message) {
    if (!message?.videoId) {
      return getPresentationState();
    }
    return mutateAndPresent(
      () =>
        reorderQueue(message.videoId, message.targetIndex, message.listId || null)
    );
  },

  async "playlist:moveVideo"(message) {
    if (!message?.videoId || !message?.targetListId) {
      return getPresentationState();
    }
    return handleMoveVideos([message.videoId], message.targetListId, message.sourceListId);
  },

  async "playlist:moveVideos"(message) {
    return handleMoveVideos(message?.videoIds, message?.targetListId, message?.sourceListId);
  },

  async "playlist:moveAll"(message) {
    if (!message?.sourceListId || !message?.targetListId) {
      return getPresentationState();
    }
    return mutateAndPresent(
      () => moveAllVideos(message.sourceListId, message.targetListId),
      { dispatch: true, ensureDefault: true }
    );
  },
};
