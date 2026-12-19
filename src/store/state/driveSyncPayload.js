// Google Drive sync payload helpers. Keeps Drive file parsing, playlist
// snapshot encoding, and backup rotation separate from network code.
import {
  DRIVE_PLAYLIST_BACKUP_LIMIT,
} from "./constants.js";
import {
  buildSyncState,
  hashString,
  normalizeSyncTimestamp,
  SYNC_FORMAT_VERSION,
} from "./syncSnapshotCore.js";

export const DRIVE_SYNC_VERSION = 1;

export function encodePlaylistSnapshot(snapshot) {
  if (!snapshot) return null;
  return {
    manifest: snapshot.manifest,
    state: snapshot.state,
  };
}
export function encodePlaylistSnapshots(snapshots = []) {
  return snapshots
    .slice(0, DRIVE_PLAYLIST_BACKUP_LIMIT)
    .map((snapshot) => encodePlaylistSnapshot(snapshot))
    .filter(Boolean);
}

function parseDrivePlaylistSnapshot(raw, legacy) {
  const manifest = raw?.manifest || {};
  if (!Array.isArray(raw?.state?.lists?.default?.queue) ||
      (manifest.version ?? (legacy ? SYNC_FORMAT_VERSION : null)) !== SYNC_FORMAT_VERSION) return null;

  // Writers sign the serialized state. Normalization can change between
  // releases, so check the original bytes before migrating to today's schema.
  const state = buildSyncState(raw.state);
  const hash = hashString(JSON.stringify(state));
  if (manifest.hash !== hash && manifest.hash !== hashString(JSON.stringify(raw.state))) {
    // Early shared files had no mandatory checksum. Never extend this
    // compatibility path to device files or to a mismatched checksum.
    if (!legacy || manifest.hash != null || !Array.isArray(raw.state.listOrder)) return null;
    if (Object.values(raw.state.lists).some(list =>
      !Array.isArray(list?.queue) || list.queue.some(entry => !entry?.id))) return null;
  }
  return {
    manifest: { ...manifest, version: SYNC_FORMAT_VERSION, hash },
    state,
    updatedAt: normalizeSyncTimestamp(manifest.updatedAt),
    hash,
  };
}

export function parseDrivePayload(raw, { legacy = false } = {}) {
  if (!raw || typeof raw !== "object" || raw.version !== DRIVE_SYNC_VERSION) {
    return null;
  }
  const playlist = parseDrivePlaylistSnapshot(raw.playlist, legacy);
  if (!playlist) return null;
  const playlistBackups = Array.isArray(raw.playlistBackups)
    ? raw.playlistBackups
        .map((item) => parseDrivePlaylistSnapshot(item, legacy))
        .filter(Boolean)
        .slice(0, DRIVE_PLAYLIST_BACKUP_LIMIT)
    : [];
  const updatedAt =
    normalizeSyncTimestamp(raw.updatedAt) ||
    normalizeSyncTimestamp(playlist.updatedAt);
  return {
    updatedAt,
    deviceId: typeof raw.deviceId === "string" ? raw.deviceId : null,
    playlist,
    playlistBackups,
  };
}

export function buildPlaylistBackups(remotePayload, nextPlaylistHash) {
  const candidates = [
    remotePayload?.playlist,
    ...(Array.isArray(remotePayload?.playlistBackups)
      ? remotePayload.playlistBackups
      : []),
  ].filter(Boolean);
  const seenHashes = new Set();
  const backups = [];
  candidates.forEach((snapshot) => {
    const hash = typeof snapshot?.hash === "string" ? snapshot.hash : "";
    if (!hash || hash === nextPlaylistHash || seenHashes.has(hash)) {
      return;
    }
    seenHashes.add(hash);
    backups.push(snapshot);
  });
  return backups.slice(0, DRIVE_PLAYLIST_BACKUP_LIMIT);
}
