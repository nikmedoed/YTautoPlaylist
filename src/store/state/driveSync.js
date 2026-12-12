// Google Drive appData sync. Each installation only updates its own replica.
import { DRIVE_SYNC_LOCAL_META_STORAGE_KEY } from "./constants.js";
import {
  buildLocalPlaylistSyncSnapshot,
  importPlaylistSyncSnapshot,
  finishPlaylistUpload,
  failPlaylistUpload,
} from "./storage.js";
import {
  buildSyncSnapshot,
  getPlaylistMutationVersion,
  readPlaylistBaseline,
  isPlaylistSyncMutationCurrent,
} from "./sync.js";
import { normalizeSyncTimestamp } from "./syncSnapshot.js";
import {
  buildPlaylistBackups,
  DRIVE_SYNC_VERSION,
  encodePlaylistSnapshot,
  encodePlaylistSnapshots,
} from "./driveSyncPayload.js";
import { readDrivePayload, writeDrivePayload } from "./driveClient.js";

import { advanceClock, covers } from "./driveReplicas.js";
import { playlistContentHash } from "./syncBaseline.js";

function hasChromeStorage() {
  return typeof chrome !== "undefined" && chrome?.storage?.local;
}

async function storageGet(key) {
  return hasChromeStorage() ? chrome.storage.local.get(key) : {};
}

async function storageSet(payload) {
  if (hasChromeStorage()) await chrome.storage.local.set(payload);
}

function createDeviceId() {
  const random =
    typeof crypto !== "undefined" && crypto?.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `drive_${Date.now().toString(36)}_${random}`;
}

async function readLocalMeta() {
  const stored = await storageGet(DRIVE_SYNC_LOCAL_META_STORAGE_KEY);
  const meta = stored?.[DRIVE_SYNC_LOCAL_META_STORAGE_KEY];
  return meta && typeof meta === "object" ? meta : {};
}

async function writeLocalMeta(meta) {
  await storageSet({
    [DRIVE_SYNC_LOCAL_META_STORAGE_KEY]: {
      ...meta,
      deviceId: meta.deviceId || createDeviceId(),
    },
  });
}

async function ensureDeviceId(meta = null) {
  const current = meta || (await readLocalMeta());
  if (typeof current.deviceId === "string" && current.deviceId) {
    return current.deviceId;
  }
  const deviceId = createDeviceId();
  await writeLocalMeta({ ...current, deviceId });
  return deviceId;
}


let driveOperation = Promise.resolve();
function serializeDriveOperation(operation) {
  const next = driveOperation.then(operation, operation);
  driveOperation = next.catch(() => {});
  return next;
}

export function pushLocalDriveSyncNow(options = {}) {
  return serializeDriveOperation(() => pushLocalDriveSync(options));
}

async function pushLocalDriveSync({
  interactive = true,
  force = false,
  expectedMutationVersion = null,
} = {}) {
  if (expectedMutationVersion !== null && !isPlaylistSyncMutationCurrent(expectedMutationVersion)) {
    return { pushed: false, skipped: true, reason: "newer-local-changes" };
  }
  const meta = await readLocalMeta();
  const deviceId = await ensureDeviceId(meta);
  let playlistImported = false;
  try {
    const remote = await readDrivePayload({ interactive, deviceId });
    const baseline = await readPlaylistBaseline();
    if (!covers(remote.payload?.clock, baseline?.clock)) {
      throw new Error("incomplete-drive-state");
    }
    if (!force && remote.payload) {
      const imported = await importPlaylistSyncSnapshot(remote.payload.playlist, {
        mergePending: true, backups: remote.payload.playlistBackups,
      });
      playlistImported = imported.imported;
      if (!imported.imported && !["unchanged", "local-pending"].includes(imported.reason)) {
        throw new Error(imported.reason);
      }
    }
    const playlist = await buildLocalPlaylistSyncSnapshot(deviceId);
    // This snapshot was built after the network read and includes edits made
    // while waiting for Drive. Only a change after this point supersedes it.
    const expectedVersion = playlist.mutationVersion;
    if (!force && remote.payload &&
        playlistContentHash(remote.payload.playlist.state) === playlistContentHash(playlist.state)) {
      const superseded = await finishPlaylistUpload({
        ...remote.payload.playlist, mutationVersion: expectedVersion, unchanged: true,
      });
      return { pushed: false, playlistImported, skipped: true, reason: "unchanged", superseded };
    }
    playlist.clock = advanceClock(remote.payload, deviceId);
    const payload = {
      version: DRIVE_SYNC_VERSION,
      updatedAt: playlist.manifest.updatedAt,
      clock: playlist.clock,
      deviceId,
      playlist: encodePlaylistSnapshot(playlist),
      playlistBackups: encodePlaylistSnapshots(
        buildPlaylistBackups(remote.payload, playlist.hash)
      ),
    };
    const file = await writeDrivePayload(payload, {
      interactive,
      existing: remote.ownFile,
      shouldContinue: () => isPlaylistSyncMutationCurrent(expectedVersion),
    });
    const now = Date.now();
    const superseded = await finishPlaylistUpload(playlist);
    await writeLocalMeta({
      ...meta,
      deviceId,
      importedFiles: null,
      fileId: file.id,
      remoteHash: payload.playlist.manifest.hash,
      remoteUpdatedAt: payload.updatedAt,
      remoteDeviceId: deviceId,
      remoteAvailable: true,
      playlistBackupCount: payload.playlistBackups.length,
      lastWriteAt: now,
      lastReadAt: now,
      lastError: null,
    });
    return {
      pushed: true,
      playlistImported,
      updatedAt: payload.updatedAt,
      superseded,
    };
  } catch (err) {
    if (err?.code === "SYNC_SUPERSEDED") {
      return { pushed: false, playlistImported, skipped: true, reason: "newer-local-changes" };
    }
    await failPlaylistUpload(err);
    await writeLocalMeta({ ...meta, deviceId, lastError: err.message });
    return { pushed: false, playlistImported, reason: err.message };
  }
}

export function importDriveSync(options = {}) {
  return serializeDriveOperation(() => importDriveSyncInternal(options));
}

async function importDriveSyncInternal({
  force = false,
  interactive = true,
  mergePending = false,
} = {}) {
  const meta = await readLocalMeta();
  const deviceId = await ensureDeviceId(meta);
  try {
    const expectedVersion = getPlaylistMutationVersion();
    const { file, payload, signature, unchanged } = await readDrivePayload({
      interactive, deviceId, knownFiles: !force && mergePending ? meta.importedFiles : null,
    });
    if (unchanged) {
      await writeLocalMeta({ ...meta, deviceId, lastReadAt: Date.now(), lastError: null });
      return { imported: false, reason: "unchanged" };
    }
    if (!payload) {
      if ((await readPlaylistBaseline())?.hash) throw new Error("incomplete-drive-state");
      await writeLocalMeta({ ...meta, deviceId, lastReadAt: Date.now(), lastError: null });
      return { imported: false, reason: "no-drive-remote" };
    }
    const playlist = payload.playlist
      ? await importPlaylistSyncSnapshot(payload.playlist, {
          force,
          mergePending, backups: payload.playlistBackups, expectedVersion,
        })
      : { imported: false };
    if (playlist.reason === "incomplete-drive-state") throw new Error(playlist.reason);
    await writeLocalMeta({
      ...meta,
      deviceId,
      importedFiles: playlist.imported || playlist.reason === "unchanged" ? signature : null,
      fileId: file?.id || meta.fileId || null,
      remoteHash: payload.playlist.manifest.hash,
      remoteUpdatedAt: payload.updatedAt,
      remoteDeviceId: payload.deviceId,
      remoteAvailable: true,
      playlistBackupCount: payload.playlistBackups?.length || 0,
      lastReadAt: Date.now(),
      lastError: null,
    });
    return {
      imported: Boolean(playlist.imported),
      playlistImported: Boolean(playlist.imported),
      pending: Boolean(playlist.pending),
      reason: playlist.reason || null,
      settingsImported: false,
      updatedAt: payload.updatedAt,
      playlistBackupCount: payload.playlistBackups?.length || 0,
    };
  } catch (err) {
    await writeLocalMeta({ ...meta, deviceId, lastError: err.message });
    return { imported: false, reason: err.message };
  }
}

export function restoreDrivePlaylistBackup(options = {}) {
  return serializeDriveOperation(() => restoreDrivePlaylistBackupInternal(options));
}

async function restoreDrivePlaylistBackupInternal({
  offset = 1,
  hash = null,
  interactive = true,
} = {}) {
  const meta = await readLocalMeta();
  const deviceId = await ensureDeviceId(meta);
  try {
    const expectedVersion = getPlaylistMutationVersion();
    const remote = await readDrivePayload({ interactive, deviceId });
    const payload = remote.payload;
    const backups = Array.isArray(payload?.playlistBackups)
      ? payload.playlistBackups
      : [];
    const index = hash
      ? backups.findIndex((snapshot) => snapshot.hash === hash)
      : Math.max(0, Math.trunc(Number(offset) || 1) - 1);
    const target = backups[index] || null;
    if (!payload?.playlist || !target) {
      return { restored: false, reason: "no-playlist-backup" };
    }
    const restored = buildSyncSnapshot(target.state, {
      deviceId,
      updatedAt: Date.now(),
    });
    const remainingBackups = backups.filter((_, itemIndex) => itemIndex !== index);
    restored.clock = advanceClock(payload, deviceId);
    const nextPayload = {
      clock: restored.clock,
      version: DRIVE_SYNC_VERSION,
      updatedAt: restored.manifest.updatedAt,
      deviceId,
      playlist: encodePlaylistSnapshot(restored),
      playlistBackups: encodePlaylistSnapshots(
        buildPlaylistBackups(
          {
            playlist: payload.playlist,
            playlistBackups: remainingBackups,
          },
          restored.hash
        )
      ),
    };
    const file = await writeDrivePayload(nextPayload, {
      interactive,
      existing: remote.ownFile,
      shouldContinue: () => isPlaylistSyncMutationCurrent(expectedVersion),
    });
    const imported = await importPlaylistSyncSnapshot(
      restored, { force: true, expectedVersion }
    );
    if (!imported.imported) throw new Error(imported.reason);
    const now = Date.now();
    await writeLocalMeta({
      ...meta,
      deviceId,
      importedFiles: null,
      fileId: file.id,
      remoteHash: restored.hash,
      remoteUpdatedAt: nextPayload.updatedAt,
      remoteDeviceId: deviceId,
      remoteAvailable: true,
      playlistBackupCount: nextPayload.playlistBackups.length,
      lastWriteAt: now,
      lastReadAt: now,
      lastError: null,
    });
    return {
      restored: true,
      updatedAt: nextPayload.updatedAt,
      backupOffset: index + 1,
      playlistBackupCount: nextPayload.playlistBackups.length,
    };
  } catch (err) {
    await failPlaylistUpload(err);
    await writeLocalMeta({ ...meta, deviceId, lastError: err.message });
    return { restored: false, reason: err.message };
  }
}

export function getDriveSyncStatus({ refreshRemote = false } = {}) {
  return refreshRemote ? serializeDriveOperation(() => readDriveStatus(true)) : readDriveStatus(false);
}

async function readDriveStatus(refreshRemote) {
  const meta = await readLocalMeta();
  if (!refreshRemote) {
    return {
      remoteAvailable: Boolean(meta.remoteAvailable || meta.remoteUpdatedAt),
      remoteHash: meta.remoteHash || null,
      remoteUpdatedAt: normalizeSyncTimestamp(meta.remoteUpdatedAt),
      remoteDeviceId: meta.remoteDeviceId || null,
      playlistBackupCount: Number(meta.playlistBackupCount) || 0,
      lastWriteAt: normalizeSyncTimestamp(meta.lastWriteAt),
      lastReadAt: normalizeSyncTimestamp(meta.lastReadAt),
      lastError: meta.lastError || null,
    };
  }
  try {
    const { file, payload } = await readDrivePayload({ interactive: false });
    const now = Date.now();
    await writeLocalMeta({
      ...meta,
      fileId: file?.id || meta.fileId || null,
      remoteAvailable: Boolean(payload),
      remoteHash: payload?.playlist?.hash || null,
      remoteUpdatedAt: normalizeSyncTimestamp(payload?.updatedAt),
      remoteDeviceId: payload?.deviceId || meta.remoteDeviceId || null,
      playlistBackupCount: payload?.playlistBackups?.length || 0,
      lastReadAt: now,
      lastError: null,
    });
    return {
      remoteAvailable: Boolean(payload),
      remoteHash: payload?.playlist?.hash || null,
      remoteUpdatedAt: normalizeSyncTimestamp(payload?.updatedAt),
      playlistRemoteUpdatedAt: normalizeSyncTimestamp(payload?.playlist?.updatedAt),
      settingsRemoteUpdatedAt: 0,
      remoteDeviceId: payload?.deviceId || null,
      playlistBackupCount: payload?.playlistBackups?.length || 0,
      playlistVersions: [payload?.playlist, ...(payload?.playlistBackups || [])]
        .filter(Boolean)
        .map((snapshot, index) => ({
          current: index === 0,
          updatedAt: normalizeSyncTimestamp(snapshot?.updatedAt),
          hash: snapshot?.hash || null,
          deviceId: snapshot?.manifest?.deviceId || null,
          listCount: Object.keys(snapshot.state.lists || {}).length,
          videoCount: Object.values(snapshot.state.lists || {}).reduce(
            (count, list) => count + (list.queue?.length || 0), 0
          ),
        })),
      playlistBackups: (payload?.playlistBackups || []).map((snapshot) => ({
        updatedAt: normalizeSyncTimestamp(snapshot?.updatedAt),
        hash: snapshot?.hash || null,
        deviceId: snapshot?.manifest?.deviceId || null,
        listCount: Object.keys(snapshot.state.lists || {}).length,
        videoCount: Object.values(snapshot.state.lists || {}).reduce(
          (count, list) => count + (list.queue?.length || 0), 0
        ),
      })),
      fileModifiedTime: file?.modifiedTime || null,
      lastWriteAt: normalizeSyncTimestamp(meta.lastWriteAt),
      lastReadAt: now,
      lastError: meta.lastError || null,
    };
  } catch (err) {
    return {
      remoteAvailable: false,
      remoteUpdatedAt: 0,
      playlistRemoteUpdatedAt: 0,
      settingsRemoteUpdatedAt: 0,
      remoteDeviceId: null,
      playlistBackupCount: Number(meta.playlistBackupCount) || 0,
      playlistBackups: [],
      fileModifiedTime: null,
      lastWriteAt: normalizeSyncTimestamp(meta.lastWriteAt),
      lastReadAt: normalizeSyncTimestamp(meta.lastReadAt),
      lastError: err.message,
    };
  }
}
