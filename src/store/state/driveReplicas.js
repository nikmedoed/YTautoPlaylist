// Each installation owns one Drive file. A write only supersedes revisions
// that installation actually read. Concurrent uploads therefore stay visible.
import { buildPlaylistBackups } from "./driveSyncPayload.js";
import { buildSyncSnapshot, mergeSyncStatesConservatively } from "./syncSnapshot.js";
import { makePlaylistBaseline } from "./syncBaseline.js";

export function covers(clock, other) {
  return Object.entries(other || {}).every(([id, n]) => (clock?.[id] || 0) >= n);
}

function joinClocks(replicas) {
  const result = {};
  for (const { clock } of replicas) {
    for (const [id, n] of Object.entries(clock)) result[id] = Math.max(result[id] || 0, n);
  }
  return result;
}

export function advanceClock(payload, deviceId) {
  const clock = { ...payload?.clock };
  clock[deviceId] = (clock[deviceId] || 0) + 1;
  return clock;
}

export function combineReplicas(replicas) {
  if (!replicas.length) return null;
  const clock = joinClocks(replicas);
  const heads = replicas.filter(item => !replicas.some(other =>
    other !== item && covers(other.clock, item.clock) && !covers(item.clock, other.clock)
  ));
  // Stable order on every reader, independent of Drive listing order.
  heads.sort((a, b) => {
    const left = a.deviceId || a.playlist.hash;
    const right = b.deviceId || b.playlist.hash;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  let result = heads[0];
  for (const branch of heads.slice(1)) {
    if (branch.playlist.hash === result.playlist.hash) continue;
    const previous = [result.playlist, ...result.playlistBackups];
    const incoming = [branch.playlist, ...branch.playlistBackups];
    const shared = previous.find(item => incoming.some(other => other.hash === item.hash));
    const state = mergeSyncStatesConservatively(branch.playlist.state, result.playlist.state,
      shared ? makePlaylistBaseline(shared.state) : null);
    const updatedAt = Math.max(result.updatedAt, branch.updatedAt);
    const playlist = buildSyncSnapshot(state, { updatedAt });
    result = {
      updatedAt,
      deviceId: null,
      playlist: { ...playlist, updatedAt },
      playlistBackups: buildPlaylistBackups({
        playlist: result.playlist,
        playlistBackups: [branch.playlist, ...result.playlistBackups, ...branch.playlistBackups],
      }, playlist.hash),
    };
  }
  return { ...result, clock, playlist: { ...result.playlist, clock } };
}
