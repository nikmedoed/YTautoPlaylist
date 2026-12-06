// An expired token must recover silently, after Chrome finishes evicting it.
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
  console.log("Drive silently refreshes expired tokens and preserves permission errors");
} finally {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
}
