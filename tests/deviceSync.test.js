// Independent local storage areas, one mock Drive. A delayed listing lets
// both devices commit against the same ancestor without serializing the race.
import assert from "node:assert/strict";
import {
  addVideos, appendVideos, buildSyncSnapshot, DRIVE_SYNC_FILE_NAME, getState, getPlaylistSyncStatus,
  importDriveSync, markVideoWatched, moveAllVideos, pushLocalDriveSyncNow,
  removeVideos, renameList, reorderQueue, replaceState, restoreDeletedEntry,
  setCurrentVideo, setListFreeze, SYNC_BASELINE_STORAGE_KEY, SYNC_LOCAL_META_STORAGE_KEY,
} from "../src/store/index.js";
import { refreshRemoteAccountSync } from "../src/background/accountSync.js";
import { optionsHandlers } from "../src/background/handlers/options.js";

const originalChrome = globalThis.chrome;
const originalFetch = globalThis.fetch;
const drive = new Map();
const events = [];
const a = {};
const b = {};
const c = {};
const area = store => ({
  async get(keys) {
    if (!keys) return structuredClone(store);
    return structuredClone(Object.fromEntries([keys].flat().map(key => [key, store[key]])));
  },
  async set(values) { Object.assign(store, structuredClone(values)); },
  async remove(keys) { for (const key of [keys].flat()) delete store[key]; },
});
function use(store) {
  globalThis.chrome = {
    storage: { local: area(store), sync: area({}) },
    identity: { getAuthToken: (_, cb) => cb("test") },
    alarms: { create: () => {} },
    runtime: { sendMessage: async msg => events.push(msg.type) },
    tabs: { query: async () => [{ id: 42 }], sendMessage: async id => events.push(id) },
  };
}

let visible = drive;
let offline = false;
let duringUpload;
let reads = 0;
let writes = 0;
function put(id, name, payload) {
  const version = String(Number(drive.get(id)?.version || 0) + 1);
  drive.set(id, { id, name, version, payload });
}
globalThis.fetch = async (url, init) => {
  if (offline) throw new Error("offline");
  const path = new URL(url).pathname;
  if (path.startsWith("/upload")) {
    const parts = init.body.split("\r\n");
    const { name } = JSON.parse(parts[3]);
    const payload = JSON.parse(parts[7]);
    const id = init.method === "POST" ? "file" + drive.size : path.split("/").pop();
    if (init.method === "PATCH") assert.equal(drive.get(id).name, name);
    assert.notEqual(name, DRIVE_SYNC_FILE_NAME);
    await duringUpload?.();
    put(id, name, payload);
    writes++;
    return Response.json({ id });
  }
  if (path.endsWith("/files")) {
    const files = [...visible.values()].map(({ id, name, version }) => ({ id, name, version }));
    return Response.json({ files: files.reverse() });
  }
  reads++;
  return Response.json(visible.get(path.split("/").pop()).payload);
};

const ids = async (list = "default") => (await getState()).lists[list].queue.map(e => e.id);
const pull = () => importDriveSync({ interactive: false, mergePending: true });
async function push() {
  const result = await pushLocalDriveSyncNow({ interactive: false });
  assert.equal(result.pushed, true, JSON.stringify(result));
  return result;
}
const first = "first000001";
const second = "other000002";
const third = "third000003";
const fourth = "extra000004";
const queue = [first, second, third].map((id, i) => ({ id, addedAt: i + 1 }));
try {
  const snapshot = buildSyncSnapshot({
    lists: { default: { queue }, keep: { name: "Before", queue: [] } },
  }, { updatedAt: Date.now() + 86400000, deviceId: "legacy" });
  // The shared-file reader used to accept files without manifest metadata.
  put("old.file~1", DRIVE_SYNC_FILE_NAME, { version: 1, playlist: { state: snapshot.state }, playlistBackups: [] });
  for (const store of [a, b, c]) {
    use(store);
    assert.equal((await pull()).imported, true);
    assert.deepEqual(await ids(), [first, second, third]);
    assert.equal((await getPlaylistSyncStatus()).pending, false);
  }
  const previousReads = reads;
  await pull();
  assert.equal(reads, previousReads);
  use(a);
  await removeVideos(first, { listId: "default" });
  await renameList("keep", "After");
  visible = structuredClone(drive);
  await push();
  use(b);
  await addVideos([{ id: fourth }]);
  await reorderQueue(third, 0);
  await setListFreeze("keep", true);
  await push();
  visible = drive;
  assert.equal(drive.size, 3);
  for (const store of [a, b, c]) {
    use(store);
    await refreshRemoteAccountSync({ force: true });
    assert.deepEqual(await ids(), [third, second, fourth]);
    const { lists } = await getState();
    assert.equal(lists.keep.name, "After");
    assert.equal(lists.keep.freeze, true);
    assert.equal((await getPlaylistSyncStatus()).pending, false);
  }
  assert.equal(a[SYNC_LOCAL_META_STORAGE_KEY].remoteHash, b[SYNC_LOCAL_META_STORAGE_KEY].remoteHash);
  assert.ok(events.includes(42) && events.includes("playlist:stateUpdated"));
  assert.equal(writes, 2);
  console.log("Concurrent Drive writes converge without losing deletion, reorder, rename or freeze");

  use(a);
  await moveAllVideos("default", "keep");
  assert.equal((await getState()).queueRemovals.length, 4);
  await push();
  use(b);
  await setCurrentVideo(third, "default");
  assert.equal((await getPlaylistSyncStatus()).pending, false);
  await addVideos([{ id: "newLocal001" }]);
  await push();
  assert.deepEqual(await ids(), ["newLocal001"]);
  assert.deepEqual(await ids("keep"), [third, second, fourth]);
  use(c);
  await pull();
  await markVideoWatched("newLocal001");
  await push();
  use(a);
  await addVideos([{ id: "afterMove01" }]);
  await push();
  assert.deepEqual(await ids(), ["afterMove01"]);
  use(b);
  await pull();
  assert.deepEqual(await ids(), ["afterMove01"]);
  assert.equal((await pushLocalDriveSyncNow()).reason, "unchanged");
  console.log("Offline bulk moves and completed videos survive later writes from stale devices");

  use(a);
  await removeVideos("afterMove01");
  await push();
  use(b);
  await pull();
  await restoreDeletedEntry(0);
  await push();
  use(a);
  await addVideos([{ id: "newLocal002" }]);
  await push();
  assert.deepEqual(await ids(), ["afterMove01", "newLocal002"]);
  assert.ok(!(await getState()).deletedHistory.some(e => e.id === "afterMove01"));
  console.log("Explicit restoration survives an offline edit without restoring deletion history");

  use(b);
  await pull();
  await removeVideos("afterMove01");
  offline = true;
  assert.equal((await pushLocalDriveSyncNow()).reason, "offline");
  assert.ok((await getPlaylistSyncStatus()).pending);
  offline = false;
  use(a);
  await addVideos([{ id: "whileOff001" }]);
  await push();
  use(b);
  duringUpload = () => addVideos([{ id: "duringUp001" }], "default");
  const manual = await optionsHandlers["sync:pushLocal"]({ force: true });
  assert.ok(manual.drivePushed);
  assert.ok((await getPlaylistSyncStatus()).pending);
  duringUpload = null;
  await push();
  use(a);
  await pull();
  assert.deepEqual(await ids(), ["newLocal002", "whileOff001", "duringUp001"]);
  console.log("Recovery and manual sync preserve edits made during a network request");

  use(b);
  await pull();
  const collected = "collected01";
  await appendVideos([{ id: collected, addedAt: 100 }], "default", { skipSeen: true });
  await removeVideos(collected, { listId: "default" });
  await push();
  use(a);
  await appendVideos([{ id: collected, addedAt: Date.now() + 86400000 }], "default", { skipSeen: true });
  await pull();
  assert.ok(!(await ids()).includes(collected));
  await addVideos([{ id: collected, addedAt: 1 }], "default");
  use(b);
  await addVideos([{ id: "otherEdit01" }], "default");
  await push();
  use(a);
  await push();
  assert.ok((await ids()).includes(collected));
  console.log("Clock skew cannot revive a concurrent collection or cancel a later explicit re-add");

  use(c);
  await pull();
  const stale = structuredClone(drive);
  use(a);
  const state = await getState();
  state.lists.default.queue.shift();
  state.queueRemovals = [];
  state.deletedHistory = [];
  await replaceState(state);
  for (let i = 0; i < 12; i++) {
    await addVideos([{ id: "rotated000" + i }]);
    await push();
  }
  use(c);
  await addVideos([{ id: "preserve001" }], "default");
  await push();
  assert.ok(!(await ids()).includes("newLocal002"));
  assert.ok((await ids()).includes("preserve001"));
  assert.ok(c[SYNC_BASELINE_STORAGE_KEY].lists.default.queue.every(e => !e.title));
  console.log("Three-way sync keeps deletions after both backup and removal logs rotate");

  const obsolete = [...drive.values()].find(file => file.payload.deviceId &&
    file.payload.deviceId !== [...drive.values()].at(-1).payload.deviceId &&
    [...drive.values()].some(other => other.payload.clock?.[file.payload.deviceId] ===
      file.payload.clock[file.payload.deviceId] && other.id !== file.id));
  assert.ok(obsolete);
  const damaged = structuredClone(obsolete.payload);
  damaged.playlist.manifest.hash = "mismatch";
  put(obsolete.id, obsolete.name, damaged);
  const expected = await ids();
  use({});
  assert.equal((await pull()).imported, true);
  assert.deepEqual(await ids(), expected);
  use(c);
  assert.equal((await pushLocalDriveSyncNow()).reason, "unchanged");
  assert.equal(drive.get(obsolete.id).payload.playlist.manifest.hash, "mismatch");
  console.log("A verified successor keeps sync working despite a damaged obsolete device file");

  await addVideos([{ id: "unpublished" }], "default");
  const before = writes;
  visible = stale;
  assert.equal((await pushLocalDriveSyncNow()).reason, "incomplete-drive-state");
  visible = drive;
  const current = [...drive.values()].at(-1);
  put(current.id, current.name, { version: 1, playlist: {} });
  assert.equal((await pushLocalDriveSyncNow()).reason, "invalid-drive-snapshot");
  assert.equal(writes, before);
  assert.ok((await getPlaylistSyncStatus()).pending);
  assert.ok((await ids()).includes("unpublished"));
  console.log("Incomplete listings and invalid snapshots never cause a blind cloud overwrite");
} finally {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
}
