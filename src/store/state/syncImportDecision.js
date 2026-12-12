// Resolve against the last accepted Drive snapshot. Device wall clocks are
// display metadata and cannot establish which offline edits were observed.
import { covers } from "./driveReplicas.js";
import { makePlaylistBaseline, playlistContentHash } from "./syncBaseline.js";
import {
  getSyncStateFingerprint, hasSyncableUserData, mergeRemoteSyncState, mergeSyncStatesConservatively,
} from "./syncSnapshot.js";

export function resolvePlaylistImport({
  local, snapshot, status, baseline, backups = [], force, mergePending,
}) {
  if (!force && baseline?.clock && !covers(snapshot.clock, baseline.clock)) {
    return { reason: "incomplete-drive-state" };
  }
  if (!force && snapshot.hash === status.remoteHash && baseline &&
      covers(baseline.clock, snapshot.clock)) {
    return { reason: status.pending ? "local-pending" : "unchanged" };
  }
  const ancestor = [snapshot, ...backups].find(item => item.hash === status.remoteHash);
  const base = baseline?.hash === status.remoteHash ? baseline :
    ancestor ? makePlaylistBaseline(ancestor.state) : null;
  const localHash = playlistContentHash(local);
  const remoteHash = playlistContentHash(snapshot.state);
  const localChanged = base ? base.contentHash !== localHash :
    !status.syncedHash || status.syncedHash !== getSyncStateFingerprint(local);
  const pending = !force && localHash !== remoteHash && localChanged &&
    (status.pending || (!status.remoteHash && hasSyncableUserData(local)));
  if (pending && !mergePending) return { reason: "local-pending" };

  const state = pending
    ? mergeSyncStatesConservatively(local, snapshot.state, base)
    : mergeRemoteSyncState(local, snapshot.state, { replace: true });
  // The manager caches by revision and length. Independent edits can have
  // identical revision numbers while displaying completely different videos.
  for (const [id, list] of Object.entries(state.lists)) {
    const old = local.lists[id];
    if (old && old.revision === list.revision &&
        JSON.stringify(old.queue) !== JSON.stringify(list.queue)) list.revision++;
  }
  return { state, pending: pending && playlistContentHash(state) !== remoteHash };
}
