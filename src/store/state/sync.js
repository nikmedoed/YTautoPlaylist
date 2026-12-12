// Playlist account sync shared helpers. Playlist data is transported through
// Google Drive appData; chrome.storage.sync is intentionally not used here.
import {
  SYNC_ALARM_NAME,
  SYNC_BASELINE_STORAGE_KEY,
  SYNC_DEBOUNCE_MS,
  SYNC_LOCAL_META_STORAGE_KEY,
  SYNC_RETRY_MS,
} from "./constants.js";
import { sanitizeState } from "./sanitizers.js";
import { getSyncStateFingerprint, normalizeSyncTimestamp } from "./syncSnapshot.js";

import { makePlaylistBaseline } from "./syncBaseline.js";

let playlistMutationVersion = 0;

export function notePlaylistSyncMutation(changedAt = Date.now()) {
  const normalizedAt = normalizeSyncTimestamp(changedAt) || Date.now();
  playlistMutationVersion += 1;
  return { changedAt: normalizedAt, mutationVersion: playlistMutationVersion };
}

export function getPlaylistMutationVersion() {
  return playlistMutationVersion;
}

export function isPlaylistSyncMutationCurrent(mutationVersion) {
  return mutationVersion === playlistMutationVersion;
}

export {
  buildSyncSnapshot,
  buildSyncState,
  getSyncStateFingerprint,
  hasSyncableUserData,
  mergeSyncStatesConservatively,
  mergeRemoteSyncState,
} from "./syncSnapshot.js";

function hasChromeStorageArea(area) {
  return typeof chrome !== "undefined" && chrome?.storage?.[area];
}

function hasChromeLocalStorage() {
  return hasChromeStorageArea("local");
}

async function storageGet(area, key) {
  return hasChromeStorageArea(area) ? chrome.storage[area].get(key) : {};
}

async function storageSet(area, payload) {
  if (hasChromeStorageArea(area)) await chrome.storage[area].set(payload);
}

function createDeviceId() {
  const random =
    typeof crypto !== "undefined" && crypto?.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `device_${Date.now().toString(36)}_${random}`;
}

async function readLocalSyncMeta() {
  const stored = await storageGet("local", SYNC_LOCAL_META_STORAGE_KEY);
  const meta = stored?.[SYNC_LOCAL_META_STORAGE_KEY];
  return meta && typeof meta === "object" ? meta : {};
}

async function writeLocalSyncMeta(meta, payload = {}) {
  await storageSet("local", {
    ...payload,
    [SYNC_LOCAL_META_STORAGE_KEY]: {
      ...meta,
      deviceId:
        typeof meta.deviceId === "string" && meta.deviceId
          ? meta.deviceId
          : createDeviceId(),
    },
  });
}

async function scheduleSyncAlarm(dueAt) {
  if (typeof chrome === "undefined") return;
  if (chrome?.alarms?.create) {
    try {
      await chrome.alarms.create(SYNC_ALARM_NAME, { when: dueAt });
    } catch (error) {
      // The pending marker has already been committed. The periodic check
      // and startup flush can still retry if Chrome rejects this alarm.
      console.warn("Playlist sync alarm unavailable", error);
    }
  }
}

export async function configurePlaylistSyncAccess() {
  return undefined;
}

export function isPlaylistSyncStorageChange() {
  return false;
}

export async function resolveRemotePlaylistSyncState(localStateInput) {
  return { state: sanitizeState(localStateInput), imported: false };
}

export async function forceRemotePlaylistSyncState(localStateInput) {
  return {
    state: sanitizeState(localStateInput),
    imported: false,
    reason: "drive-sync-required",
  };
}

export async function readPlaylistBaseline() {
  const stored = await storageGet("local", SYNC_BASELINE_STORAGE_KEY);
  return stored[SYNC_BASELINE_STORAGE_KEY] || null;
}

function baselinePayload(snapshot) {
  return { [SYNC_BASELINE_STORAGE_KEY]: {
    ...makePlaylistBaseline(snapshot.state),
    hash: snapshot.hash,
    clock: snapshot.clock || {},
  } };
}

export async function recordImportedPlaylistSyncSnapshot(
  snapshot,
  stateInput,
  { force = false, pending = null, payload = {} } = {}
) {
  if (!snapshot?.state) return;
  const now = Date.now();
  const state = sanitizeState(stateInput);
  const localHash = getSyncStateFingerprint(state);
  const remoteHash = typeof snapshot.hash === "string" ? snapshot.hash : "";
  const localMeta = await readLocalSyncMeta();
  const remoteUpdatedAt = normalizeSyncTimestamp(snapshot.updatedAt || snapshot.manifest?.updatedAt);
  const mergedNeedsPush =
    !force &&
    (typeof pending === "boolean" ? pending : localHash !== remoteHash);
  const flushAfter = mergedNeedsPush
    ? Math.min(localMeta.flushAfter || Infinity, now + SYNC_DEBOUNCE_MS) : null;
  const baselineUpdatedAt =
    force || !mergedNeedsPush
      ? remoteUpdatedAt || now
      : Math.max(
          normalizeSyncTimestamp(localMeta.localUpdatedAt),
          remoteUpdatedAt,
          now
        );
  await writeLocalSyncMeta({
    ...localMeta,
    localUpdatedAt: baselineUpdatedAt,
    localHash,
    syncedUpdatedAt: baselineUpdatedAt,
    syncedHash: mergedNeedsPush ? remoteHash : localHash,
    remoteUpdatedAt,
    remoteHash,
    remoteDeviceId: snapshot.manifest?.deviceId || localMeta.remoteDeviceId || null,
    pending: mergedNeedsPush,
    pendingSince: mergedNeedsPush ? localMeta.pendingSince || now : null,
    flushAfter,
    lastError: null,
  }, { ...payload, ...baselinePayload(snapshot) });
  if (flushAfter) await scheduleSyncAlarm(flushAfter);
}

export async function recordPushedPlaylistSyncSnapshot(snapshot, superseded = false) {
  if (!snapshot?.state) return;
  const now = Date.now();
  const localHash = getSyncStateFingerprint(snapshot.state);
  const remoteHash = typeof snapshot.hash === "string" ? snapshot.hash : localHash;
  const localMeta = await readLocalSyncMeta();
  await writeLocalSyncMeta({
    ...localMeta,
    localUpdatedAt: superseded ? localMeta.localUpdatedAt : normalizeSyncTimestamp(snapshot.manifest?.updatedAt) || now,
    localHash: superseded ? localMeta.localHash || null : localHash,
    syncedUpdatedAt: normalizeSyncTimestamp(snapshot.manifest?.updatedAt) || now,
    syncedHash: remoteHash,
    remoteUpdatedAt: normalizeSyncTimestamp(snapshot.manifest?.updatedAt) || now,
    remoteHash,
    remoteDeviceId: snapshot.manifest?.deviceId || localMeta.remoteDeviceId || null,
    pending: superseded,
    pendingSince: superseded ? localMeta.pendingSince || now : null,
    flushAfter: superseded ? localMeta.flushAfter || now + SYNC_DEBOUNCE_MS : null,
    lastWriteAt: snapshot.unchanged ? localMeta.lastWriteAt || null : now,
    lastError: null,
  }, baselinePayload(snapshot));
  if (superseded) await scheduleSyncAlarm(localMeta.flushAfter || now + SYNC_DEBOUNCE_MS);
}

export async function recordPlaylistSyncError(error) {
  const localMeta = await readLocalSyncMeta();
  const now = Date.now();
  const pending = Boolean(localMeta.pending);
  const flushAfter = pending ? now + SYNC_RETRY_MS : null;
  await writeLocalSyncMeta({
    ...localMeta,
    pending,
    flushAfter,
    lastError: error?.message || String(error),
    lastErrorAt: now,
  });
  if (flushAfter) await scheduleSyncAlarm(flushAfter);
}

export async function getPlaylistSyncStatus() {
  const meta = await readLocalSyncMeta();
  return {
    localDeviceId: meta.deviceId || null,
    localUpdatedAt: normalizeSyncTimestamp(meta.localUpdatedAt),
    localHash: meta.localHash || null,
    syncedUpdatedAt: normalizeSyncTimestamp(meta.syncedUpdatedAt),
    syncedHash: meta.syncedHash || null,
    remoteUpdatedAt: normalizeSyncTimestamp(meta.remoteUpdatedAt),
    remoteHash: meta.remoteHash || null,
    remoteDeviceId: meta.remoteDeviceId || null,
    remoteChunkCount: 0,
    pending: Boolean(meta.pending),
    pendingSince: normalizeSyncTimestamp(meta.pendingSince),
    flushAfter: normalizeSyncTimestamp(meta.flushAfter),
    lastWriteAt: normalizeSyncTimestamp(meta.lastWriteAt),
    lastError: meta.lastError || null,
    remoteAvailable: Boolean(meta.remoteUpdatedAt),
    technicalOnly: false,
  };
}

export async function schedulePlaylistSync(
  stateInput,
  { immediate = false, changedAt = Date.now(), payload = {} } = {}
) {
  if (!hasChromeLocalStorage()) return;
  const localMeta = await readLocalSyncMeta();
  const now = normalizeSyncTimestamp(changedAt) || Date.now();
  const pendingSince = Math.min(localMeta.pendingSince || now, now);
  const dueAt = immediate ? now : Math.min(now + SYNC_DEBOUNCE_MS, pendingSince + SYNC_RETRY_MS);
  await writeLocalSyncMeta({
    ...localMeta,
    localUpdatedAt: now,
    pending: true,
    pendingSince,
    flushAfter: dueAt,
    lastError: null,
  }, payload);
  await scheduleSyncAlarm(dueAt);
}

export async function writePendingPlaylistSync(stateInput = null, options = {}) {
  if (!hasChromeLocalStorage()) {
    return { wrote: false, reason: "storage-unavailable" };
  }
  const force = Boolean(options.force);
  const localMeta = await readLocalSyncMeta();
  if (!localMeta.pending) {
    return { wrote: false, reason: "not-pending" };
  }
  const now = Date.now();
  const flushAfter = normalizeSyncTimestamp(localMeta.flushAfter);
  if (!force && flushAfter > now && flushAfter <= now + SYNC_RETRY_MS) {
    await scheduleSyncAlarm(flushAfter);
    return { wrote: false, reason: "debounced" };
  }
  const localHash = getSyncStateFingerprint(stateInput);
  if (!force && localHash === localMeta.remoteHash) {
    await writeLocalSyncMeta({
      ...localMeta,
      pending: false,
      pendingSince: null,
      flushAfter: null,
      lastError: null,
    });
    return { wrote: false, reason: "unchanged" };
  }
  await writeLocalSyncMeta({
    ...localMeta,
    localHash,
    pending: true,
    pendingSince: localMeta.pendingSince || now,
    flushAfter: null,
    lastError: null,
  });
  return {
    wrote: false,
    ready: true,
    reason: "drive-pending",
    mutationVersion: playlistMutationVersion,
  };
}
