// An expired token must recover silently, after Chrome finishes evicting it.
import { parseDrivePayload } from "../src/store/state/driveSyncPayload.js";
import { hashString } from "../src/store/state/syncSnapshotCore.js";
import assert from "node:assert/strict";
import { findDriveFile } from "../src/store/state/driveClient.js";
import { clearToken } from "../src/auth.js";

const originalChrome = globalThis.chrome;
const originalFetch = globalThis.fetch;
let cachedToken = "expired";
const authRequests = [];
const requests = [];
globalThis.chrome = {
  runtime: {},
  storage: { local: { set() {} } },
  identity: {
    getAuthToken(options, callback) {
      authRequests.push(options.interactive);
      callback(cachedToken);
    },
    removeCachedAuthToken({ token }, callback) {
      assert.equal(token, cachedToken);
      setTimeout(() => {
        cachedToken = "fresh";
        callback();
      }, 0);
    },
  },
};
globalThis.fetch = async (_url, init) => {
  requests.push(init.headers.Authorization);
  return init.headers.Authorization === "Bearer expired"
    ? { status: 401, ok: false }
    : { status: 200, ok: true, json: async () => ({ files: [{ id: "cloud" }] }) };
};
try {
  assert.equal((await findDriveFile()).id, "cloud");
  assert.deepEqual(requests, ["Bearer expired", "Bearer fresh"]);
  assert.deepEqual(authRequests, [false, false]);
  // Do not retry permission errors as authentication failures.
  globalThis.fetch = async () => ({
    status: 403, ok: false, text: async () => "Permission denied",
  });
  await assert.rejects(findDriveFile(), (error) => error.status === 403);
  assert.equal(authRequests.length, 2);
  await clearToken();
  const attempts = [];
  globalThis.chrome.identity.getAuthToken = ({ interactive }, callback) => {
    attempts.push(interactive);
    globalThis.chrome.runtime.lastError = { message: "OAuth2 request failed: Connection failed (-105)." };
    callback();
    delete globalThis.chrome.runtime.lastError;
  };
  await assert.rejects(findDriveFile({ interactive: true }), /-105/);
  assert.deepEqual(attempts, [false, false]);
  console.log("Drive silently refreshes expired tokens and preserves permission errors");
} finally {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
}

{
  const state = { listOrder: ['default'], lists: { default: { queue: [{ id: 'legacy00001', addedAt: 1 }] } } };
  const raw = { version: 1, playlist: { state, manifest: { version: 1, hash: hashString(JSON.stringify(state)) } } };
  const migrated = parseDrivePayload(raw);
  assert.equal(migrated.playlist.state.lists.default.queue[0].id, 'legacy00001');
  assert.ok(parseDrivePayload(JSON.parse(JSON.stringify({ version: 1, playlist: migrated.playlist }))));
  state.lists.default.queue = [];
  assert.equal(parseDrivePayload(raw, { legacy: true }), null);
  delete raw.playlist.manifest;
  assert.equal(parseDrivePayload(raw), null);
  console.log('Original checksums survive schema migration and mismatched checksums fail closed');
}
