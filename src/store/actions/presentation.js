// Presentation-state builder for UI consumers. Converts raw store state into popup/content friendly list and queue details.
import { queueHistory } from "./history.js";
import { HISTORY_LIMIT, getState, sanitizeState, sanitizeVideoProgressMap } from "../state/index.js";
import {
  AUTO_COLLECT_COOLDOWN_MS,
  ensureAutoCollectMeta,
} from "./core.js";

export function buildPresentationState(stateInput) {
  const state = sanitizeState(stateInput);
  const autoMeta = ensureAutoCollectMeta(state);
  const listsMeta = state.listOrder
    .map((id) => state.lists[id])
    .filter(Boolean)
    .map((list) => ({
      id: list.id,
      name: list.name,
      freeze: list.freeze,
      length: list.queue.length,
      revision: Number.isInteger(list.revision) ? list.revision : 0,
    }));
  const events = queueHistory(state, state.currentListId);
  const currentList = state.lists[state.currentListId];
  return {
    lists: listsMeta,
    currentListId: state.currentListId,
    activeListId: state.currentListId,
    currentVideoId: state.currentVideoId,
    currentTabId: state.currentTabId,
    videoProgress: sanitizeVideoProgressMap(state.videoProgress),
    currentQueue: currentList
      ? {
          id: currentList.id,
          name: currentList.name,
          freeze: currentList.freeze,
          queue: currentList.queue,
          currentIndex: currentList.currentIndex,
        }
      : null,
    history: events.filter(item => item.kind === "watched").slice(0, HISTORY_LIMIT),
    deletedHistory: events.filter(item => item.kind === "deleted").slice(0, HISTORY_LIMIT),
    legacyHistoryCount: events.filter(item => item.kind === "legacy").length,
    autoCollect: {
      lastRunAt: autoMeta.lastRunAt || 0,
      lastAdded: autoMeta.lastAdded || 0,
      lastFetched: autoMeta.lastFetched || 0,
      nextAutoCollectAt: autoMeta.nextAutoCollectAt || 0,
      cooldownMs: AUTO_COLLECT_COOLDOWN_MS,
    },
  };
}

export async function getPresentationState() {
  return buildPresentationState(await getState());
}
