// Compact common ancestor for offline edits. Queue membership survives log
// rotation without keeping another copy of titles, thumbnails and descriptions.
import { hashString, buildSyncState } from "./syncSnapshotCore.js";

export function playlistContentHash(input) {
  const state = buildSyncState(input);
  delete state.currentListId;
  delete state.currentVideoId;
  for (const list of Object.values(state.lists)) {
    delete list.currentIndex;
    delete list.revision;
  }
  return hashString(JSON.stringify(state));
}

export function makePlaylistBaseline(state) {
  return {
    contentHash: playlistContentHash(state),
    lists: Object.fromEntries(Object.entries(state.lists).map(([id, list]) => [
      id, {
        name: list.name,
        freeze: list.freeze,
        queue: list.queue.map(({ id, addedAt }) => ({ id, addedAt })),
      },
    ])),
    listOrder: state.listOrder,
    queueRemovals: state.queueRemovals,
    history: state.history.map(({ id, listId, watchedAt }) => ({ id, listId, watchedAt })),
    deletedHistory: state.deletedHistory.map(({ id, listId, deletedAt }) => ({ id, listId, deletedAt })),
    videoProgress: state.videoProgress,
  };
}

function removalEvents(state, known = null) {
  const keys = new Set();
  const add = (id, listId, timestamp) => {
    const key = `${listId || ""}\0${id}`;
    const event = `${key}\0${timestamp}`;
    if (!known) keys.add(event);
    else if (!known.has(event)) keys.add(key);
  };
  for (const item of state.queueRemovals) add(item.id, item.listId, item.removedAt);
  for (const item of state.deletedHistory) add(item.id, item.listId, item.deletedAt);
  // Older builds recorded completion in history without a queue removal.
  // Only a new completion counts, so a deliberate later re-add survives.
  for (const item of state.history) {
    if (item.listId && !state.lists[item.listId]?.freeze) {
      add(item.id, item.listId, item.watchedAt);
    }
  }
  return keys;
}

// If one device removed an existing entry, the unchanged copy on the other
// device is not an addition. This also works with skewed device clocks.
export function reconcileMembership(local, remote, base) {
  if (!base) return;
  const known = removalEvents(base);
  const removedHere = removalEvents(local, known);
  const removedThere = removalEvents(remote, known);
  for (const [id, list] of Object.entries(base.lists)) {
    const a = local.lists[id];
    const b = remote.lists[id];
    if (!a || !b) {
      delete local.lists[id];
      delete remote.lists[id];
      continue;
    }
    for (const field of ["name", "freeze"]) {
      if (b[field] === list[field]) b[field] = a[field];
    }
    const before = new Map(list.queue.map(entry => [entry.id, entry.addedAt]));
    const localIds = new Set(a.queue.map(entry => entry.id));
    const remoteIds = new Set(b.queue.map(entry => entry.id));
    // A new removal beats a concurrent auto-collection, even if that device's
    // clock runs ahead. A removal in the baseline was already seen by a user
    // restoring a video, so it must never cancel that restoration.
    const keep = (other, removed, entry) => other.has(entry.id) || (
      !removed.has(`${id}\0${entry.id}`) && !removed.has(`\0${entry.id}`) &&
      (!before.has(entry.id) || before.get(entry.id) !== entry.addedAt)
    );
    a.queue = a.queue.filter(entry => keep(remoteIds, removedThere, entry));
    b.queue = b.queue.filter(entry => keep(localIds, removedHere, entry));
  }
  for (const field of ["history", "deletedHistory"]) {
    const key = item => JSON.stringify([item.listId, item.id,
      field === "history" ? item.watchedAt : item.deletedAt]);
    const old = new Set(base[field].map(key));
    const a = new Set(local[field].map(key));
    const b = new Set(remote[field].map(key));
    local[field] = local[field].filter(item => !old.has(key(item)) || b.has(key(item)));
    remote[field] = remote[field].filter(item => !old.has(key(item)) || a.has(key(item)));
  }
  for (const [id, previous] of Object.entries(base.videoProgress)) {
    const a = local.videoProgress[id];
    const b = remote.videoProgress[id];
    if (!a && b?.updatedAt === previous.updatedAt) delete remote.videoProgress[id];
    if (!b && a?.updatedAt === previous.updatedAt) delete local.videoProgress[id];
  }
}

// Preserve a unilateral reorder. Insert new runs beside the next surviving
// neighbour, with Drive order breaking ties between simultaneous reorders.
export function mergeOrderedIds(remote, local, base = []) {
  const a = new Set(local);
  const b = new Set(remote);
  const common = base.filter(id => a.has(id) && b.has(id));
  const shared = new Set(common);
  const reordered = ids => ids.filter(id => shared.has(id)).some((id, i) => id !== common[i]);
  const preferLocal = reordered(local) && !reordered(remote);
  const primary = preferLocal ? local : remote;
  const secondary = preferLocal ? remote : local;
  const present = new Set(primary);
  const before = new Map();
  let run = [];
  for (const id of secondary) {
    if (present.has(id)) {
      if (run.length) before.set(id, run);
      run = [];
    } else {
      run.push(id);
    }
  }
  return primary.flatMap(id => [...(before.get(id) || []), id]).concat(run);
}
