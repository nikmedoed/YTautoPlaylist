// Runs subscription auto-collection and default-list refill logic. Contains fetch-window calculation, dedupe state, append flow, and progress dispatch.
import {
  appendVideos,
  consumePendingNotifications,
  DEFAULT_LIST,
  getPresentationState,
  getState,
  getAutoCollectMeta,
  queueListEmptyNotification,
  recordDefaultAutoCollect,
  shouldAutoRefreshDefault,
} from "../store/index.js";
import { COLLECTION_WINDOW_MS } from "./constants.js";
import { sendCollectionProgress, notifyState } from "./channel.js";
import { collectVideos } from "../playlist.js";
import { resolveThumbnailUrl } from "../utils.js";

let activeCollection = null;
let defaultAutoCollectPromise = null;

function addEntryIds(target, entries) {
  if (!(target instanceof Set) || !Array.isArray(entries)) {
    return target;
  }
  for (const entry of entries) {
    const id = typeof entry === "string"
      ? entry.trim()
      : entry && typeof entry === "object" && typeof entry.id === "string"
        ? entry.id.trim()
        : "";
    if (id) {
      target.add(id);
    }
  }
  return target;
}

export function collectAutoCollectSeenIds(
  state,
  { listId = DEFAULT_LIST } = {}
) {
  const seenIds = new Set();
  // The cursor intentionally stays at the previous successful run start. That
  // avoids misses, but it means the next run re-queries a multi-day window and
  // needs a durable per-default-list dedupe memory.
  addEntryIds(seenIds, state?.autoCollect?.seenIds || []);
  addEntryIds(seenIds, state?.lists?.[listId]?.queue || []);
  for (const entries of [state?.history, state?.deletedHistory, state?.queueRemovals]) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if ((entry?.listId || DEFAULT_LIST) === listId) addEntryIds(seenIds, [entry]);
    }
  }
  return seenIds;
}

export async function dispatchNotifications() {
  const notifications = await consumePendingNotifications();
  if (!notifications?.length) return;
  for (const note of notifications) {
    if (note.type !== "listEmpty") continue;
    const title = "Список закончился";
    const message = note.name
      ? `Очередь «${note.name}» пустая`
      : "Дополнительный список пустой";
    try {
      await chrome.notifications.create(
        `yta_list_empty_${note.listId || Date.now()}`,
        {
          type: "basic",
          iconUrl: chrome.runtime.getURL("icon/icon.png"),
          title,
          message,
        }
      );
    } catch (err) {
      console.warn("Failed to show notification", err);
    }
  }
}

async function resolveCollectionStartDate() {
  const meta = await getAutoCollectMeta();
  const cursorTs = meta?.lastRunAt || 0;

  if (cursorTs > 0) {
    const dt = new Date(cursorTs);
    if (!Number.isNaN(dt.getTime())) {
      return dt;
    }
  }
  return new Date(Date.now() - COLLECTION_WINDOW_MS);
}

// Manual and automatic requests share one fetch and one cursor update.
export function collectAndAppendSubscriptions({ origin = "auto" } = {}) {
  if (!activeCollection) {
    activeCollection = collectSubscriptions(origin).finally(() => {
      activeCollection = null;
    });
  }
  return activeCollection;
}

async function collectSubscriptions(origin) {
  const context = { origin };
  const runStartedAt = Date.now();
  const startDate = await resolveCollectionStartDate();
  const before = await getState();
  const queueBefore = before.lists?.[DEFAULT_LIST]?.queue?.length || 0;
  const existingIds = collectAutoCollectSeenIds(before);
  sendCollectionProgress({
    ...context,
    phase: "start",
    startDate: startDate.toISOString(),
  });
  try {
    const entries = await collectVideos(
      startDate,
      (event) => sendCollectionProgress({ ...context, ...event }),
      { excludeIds: existingIds }
    );
    const uniqueEntries = [];
    let skippedExisting = 0;
    for (const entry of entries) {
      if (!entry?.id) continue;
      if (existingIds.has(entry.id)) {
        skippedExisting += 1;
        continue;
      }
      existingIds.add(entry.id);
      const thumbnail = resolveThumbnailUrl(entry);
      uniqueEntries.push({ ...entry, thumbnail });
    }
    sendCollectionProgress({
      ...context,
      phase: "readyToAdd",
      videoCount: uniqueEntries.length,
      skippedExisting,
      sourceTotal: entries.length,
    });
    sendCollectionProgress({
      ...context,
      phase: "adding",
      addCount: uniqueEntries.length,
      queueBefore,
    });
    const { state: afterAdd, added } = await appendVideos(uniqueEntries, DEFAULT_LIST, {
      skipSeen: true,
    });
    const newLength = afterAdd.lists[DEFAULT_LIST].queue.length;
    skippedExisting += uniqueEntries.length - added;
    await recordDefaultAutoCollect({
      added,
      fetched: uniqueEntries.length,
      startedAt: runStartedAt,
    });
    await notifyState();
    await dispatchNotifications();
    const presentation = await getPresentationState();
    sendCollectionProgress({
      ...context,
      phase: "complete",
      added,
      fetched: uniqueEntries.length,
      queueLength: newLength,
      skippedExisting,
    });
    return {
      origin,
      added,
      fetched: uniqueEntries.length,
      state: presentation,
    };
  } catch (err) {
    sendCollectionProgress({
      ...context,
      phase: "error",
      message: err?.message || "Не удалось собрать подписки",
    });
    throw err;
  }
}

async function refillDefaultQueue() {
  const { shouldCollect, onCooldown, queueLength } =
    await shouldAutoRefreshDefault();

  if (!shouldCollect && !onCooldown) return;
  if (shouldCollect) {
    const { state } = await collectAndAppendSubscriptions();
    const length = state.lists.find((list) => list.id === DEFAULT_LIST)?.length;
    if (length !== 0) return;
  } else if (queueLength !== 0) {
    return;
  }
  await queueListEmptyNotification(DEFAULT_LIST);
  await notifyState();
  await dispatchNotifications();
}

export async function ensureDefaultQueueFilled(options = {}) {
  // Take the lock before the asynchronous eligibility check.
  if (!defaultAutoCollectPromise) {
    defaultAutoCollectPromise = refillDefaultQueue()
      .catch((err) => console.error("Auto-collection failed", err))
      .finally(() => {
        defaultAutoCollectPromise = null;
      });
  }
  if (options?.awaitCompletion) await defaultAutoCollectPromise;
}
