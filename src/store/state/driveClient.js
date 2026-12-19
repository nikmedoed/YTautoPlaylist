// Google Drive appData transport. Authentication and HTTP details stay here so
// playlist synchronization can focus on snapshots and conflict handling.
import { getToken, clearToken } from "../../auth.js";
import { DRIVE_SYNC_FILE_NAME } from "./constants.js";
import { parseDrivePayload } from "./driveSyncPayload.js";

import { combineReplicas, covers } from "./driveReplicas.js";

const REPLICA_PREFIX = "ytautoplaylist-device-";
const cache = new Map();
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";

function formatDriveError(status, textValue) {
  try {
    const parsed = JSON.parse(textValue);
    const error = parsed?.error;
    const reason = error?.errors?.[0]?.reason || error?.status || "";
    const message = error?.message || textValue;
    return [`Drive API failed: ${status}`, reason, message]
      .filter(Boolean)
      .join(" - ")
      .slice(0, 500);
  } catch {
    return `Drive API failed: ${status}${textValue ? ` - ${textValue.slice(0, 300)}` : ""}`;
  }
}

async function driveFetch(
  url,
  init = {},
  { interactive = false, shouldContinue = null } = {}
) {
  const token = await getToken({ interactive });
  const signal = AbortSignal.timeout(25000);
  if (typeof shouldContinue === "function" && !shouldContinue()) {
    const error = new Error("Playlist sync superseded by newer local changes");
    error.code = "SYNC_SUPERSEDED";
    throw error;
  }
  const headers = { ...(init.headers || {}), Authorization: `Bearer ${token}` };
  let response = await fetch(url, { ...init, headers, signal });
  if (response.status === 401) {
    await clearToken();
    const refreshed = await getToken({ interactive });
    if (typeof shouldContinue === "function" && !shouldContinue()) {
      const error = new Error("Playlist sync superseded by newer local changes");
      error.code = "SYNC_SUPERSEDED";
      throw error;
    }
    response = await fetch(url, {
      ...init,
      signal,
      headers: { ...headers, Authorization: `Bearer ${refreshed}` },
    });
  }
  if (!response.ok) {
    const textValue = await response.text();
    const error = new Error(formatDriveError(response.status, textValue));
    error.status = response.status;
    error.body = textValue;
    throw error;
  }
  return response;
}

async function listDriveFiles(interactive) {
  const params = new URLSearchParams({
    spaces: "appDataFolder",
    fields: "nextPageToken,incompleteSearch,files(id,name,modifiedTime,version)",
    q: `(name='${DRIVE_SYNC_FILE_NAME}' or name contains '${REPLICA_PREFIX}') and trashed=false`,
  });
  const files = [];
  do {
    const response = await driveFetch(`${DRIVE_API}/files?${params}`, { cache: "no-store" }, { interactive });
    const page = await response.json();
    if (!Array.isArray(page.files) || page.incompleteSearch) throw new Error("incomplete-drive-state");
    files.push(...page.files);
    if (!page.nextPageToken) break;
    params.set("pageToken", page.nextPageToken);
  } while (params.has("pageToken"));
  return files.sort((a, b) => (Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime)) ||
    String(a.id).localeCompare(String(b.id)));
}

export async function findDriveFile({ interactive = false } = {}) {
  return (await listDriveFiles(interactive))[0] || null;
}

function replicaName(deviceId) {
  return `${REPLICA_PREFIX}${deviceId}.json`;
}

async function readReplica(file, interactive) {
  const cached = cache.get(file.id);
  if (file.version && cached?.version === file.version) return cached.payload;
  const response = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media`,
    { cache: "no-store" }, { interactive }
  );
  const raw = await response.json();
  const legacy = file.name === DRIVE_SYNC_FILE_NAME;
  const payload = parseDrivePayload(raw, { legacy });
  if (!payload && (legacy || !raw?.clock)) throw new Error("invalid-drive-snapshot");
  if (legacy) {
    payload.clock = legacyClock(file);
  } else {
    if (file.name !== replicaName(raw.deviceId) || !raw.clock?.[raw.deviceId] ||
        !Object.entries(raw.clock).every(([id, n]) =>
          // Drive file IDs are opaque. Only installation IDs are generated here.
          /^(drive_[\w-]+|legacy_.+)$/.test(id) && Number.isSafeInteger(n) && n > 0)) {
      throw new Error("invalid-drive-replica");
    }
    if (!payload) return { invalid: true, clock: raw.clock };
    payload.clock = raw.clock;
  }
  if (file.version) cache.set(file.id, { version: file.version, payload });
  return payload;
}

function legacyClock(file) {
  return { [`legacy_${file.id}`]: Number(file.version) || 1 };
}

export async function readDrivePayload({ interactive = false, deviceId, knownFiles } = {}) {
  const files = await listDriveFiles(interactive);
  // Older releases could create several identically named files on first use.
  // Read the most recently modified legacy copy, never patch it.
  const legacy = files.find(file => file.name === DRIVE_SYNC_FILE_NAME);
  const active = files.filter(file => file === legacy ||
    (file.name?.startsWith(REPLICA_PREFIX) && file.name.endsWith(".json")));
  const signature = active.length && active.every(file => file.version)
    ? JSON.stringify(active.map(file => [file.id, file.version])) : null;
  if (signature && signature === knownFiles) return { unchanged: true };
  const devices = active.filter(file => file !== legacy);
  const results = await Promise.all(devices.map(file => readReplica(file, interactive)));
  const replicas = results.filter(item => !item.invalid);
  // A damaged obsolete copy cannot block a verified successor. Never
  // discard an unobserved change or patch a file we couldn't validate.
  for (const item of results.filter(item => item.invalid)) {
    if (!replicas.some(other => covers(other.clock, item.clock) && !covers(item.clock, other.clock))) {
      throw new Error("invalid-drive-snapshot");
    }
  }
  if (legacy && (!legacy.version || !replicas.some(item => covers(item.clock, legacyClock(legacy))))) {
    replicas.push(await readReplica(legacy, interactive));
  }
  return {
    signature,
    file: active[0] || null,
    ownFile: devices.find((file, i) => !results[i].invalid && file.name === replicaName(deviceId)) || null,
    payload: combineReplicas(replicas),
  };
}

export async function writeDrivePayload(
  payload,
  { interactive = true, existing = null, shouldContinue = null } = {}
) {
  const existingFile = existing;
  const name = replicaName(payload.deviceId);
  if (existingFile && existingFile.name !== name) throw new Error("wrong-drive-replica");
  const metadata = existingFile?.id ? { name } : { name, parents: ["appDataFolder"] };
  const boundary = `yta_drive_sync_${Date.now()}`;
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(payload),
    `--${boundary}--`,
    "",
  ].join("\r\n");
  const target = existingFile?.id
    ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFile.id)}`
    : `${DRIVE_UPLOAD_API}/files`;
  const params = new URLSearchParams({ uploadType: "multipart", fields: "id,modifiedTime" });
  const response = await driveFetch(
    `${target}?${params}`,
    {
      method: existingFile?.id ? "PATCH" : "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    },
    { interactive, shouldContinue }
  );
  return response.json();
}
