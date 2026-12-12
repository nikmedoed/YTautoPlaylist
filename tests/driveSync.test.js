// Drive sync tests. Covers appData payload backup rotation and rollback.
import assert from 'assert';
import {
  addVideos,
  buildSyncSnapshot,
  DRIVE_SYNC_LOCAL_META_STORAGE_KEY,
  getPlaylistSyncStatus,
  getState,
  importDriveSync,
  notePlaylistSyncMutation,
  pushLocalDriveSyncNow,
  pushLocalPlaylistSyncNow,
  replaceState,
  restoreDrivePlaylistBackup,
} from '../src/store/index.js';
import { optionsHandlers } from '../src/background/handlers/options.js';

function installChromeStorageMock() {
  const stores = { local: {}, sync: {} };
  function getFromStore(store, keys) {
    if (keys == null) return { ...store };
    if (typeof keys === 'string') return { [keys]: store[keys] };
    if (Array.isArray(keys)) {
      return Object.fromEntries(keys.map((key) => [key, store[key]]));
    }
    return Object.fromEntries(
      Object.keys(keys).map((key) => [key, store[key] ?? keys[key]])
    );
  }
  globalThis.chrome = {
    alarms: { create: () => {} },
    runtime: { lastError: null },
    identity: {
      getAuthToken: (_details, callback) => callback('token'),
      removeCachedAuthToken: () => {},
    },
    storage: {
      local: {
        get: async (keys) => getFromStore(stores.local, keys),
        set: async (payload) => Object.assign(stores.local, payload),
        remove: async (keys) =>
          (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete stores.local[key]),
      },
      sync: {
        get: async (keys) => getFromStore(stores.sync, keys),
        set: async (payload) => Object.assign(stores.sync, payload),
        remove: async (keys) =>
          (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete stores.sync[key]),
      },
    },
  };
  return { stores, restore: () => delete globalThis.chrome };
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function parseMultipartDrivePayload(body) {
  const parts = String(body).split('Content-Type: application/json; charset=UTF-8');
  if (parts.length < 3) throw new Error('Drive multipart body is missing payload');
  return JSON.parse(parts[2].replace(/^\s+/, '').split('\r\n--')[0]);
}

function installDriveFetchMock({ onUpload = null } = {}) {
  const originalFetch = globalThis.fetch;
  let payload = null;
  let name = 'ytautoplaylist-sync.json';
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes('/upload/drive/v3/files')) {
      onUpload?.();
      payload = parseMultipartDrivePayload(init.body);
      name = JSON.parse(init.body.split('\r\n')[3]).name;
      return jsonResponse({ id: 'drive-file', modifiedTime: '2026-06-18T00:00:01Z' });
    }
    if (href.includes('/drive/v3/files?')) {
      return jsonResponse({
        files: payload
          ? [{ id: 'drive-file', name, modifiedTime: '2026-06-18T00:00:00Z' }]
          : [],
      });
    }
    if (href.includes('/drive/v3/files/drive-file?alt=media')) {
      return jsonResponse(payload);
    }
    throw new Error(`Unexpected Drive URL: ${href}`);
  };
  return {
    get payload() {
      return payload;
    },
    setPayload(nextPayload) {
      name = `ytautoplaylist-device-${nextPayload.deviceId}.json`;
      payload = {
        ...nextPayload,
        clock: { ...payload.clock, [nextPayload.deviceId]: 1 },
      };
    },
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

{
  const chromeMock = installChromeStorageMock();
  let mutateDuringUpload = false;
  const driveMock = installDriveFetchMock({
    onUpload: () => {
      if (mutateDuringUpload) notePlaylistSyncMutation();
    },
  });
  try {
    await replaceState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'raceGuard01', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    const activity = notePlaylistSyncMutation();
    mutateDuringUpload = true;
    const pushed = await pushLocalDriveSyncNow({
      interactive: false,
      expectedMutationVersion: activity.mutationVersion,
    });
    assert.strictEqual(pushed.pushed, true);
    assert.strictEqual(pushed.superseded, true);
    assert.strictEqual((await getPlaylistSyncStatus()).pending, true);
    console.log('Drive upload completion cannot clear newer pending changes');
  } finally {
    driveMock.restore();
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  const driveMock = installDriveFetchMock();
  try {
    await replaceState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'driveBack01', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    assert.strictEqual((await pushLocalDriveSyncNow({ interactive: false })).pushed, true);
    assert.strictEqual(driveMock.payload.playlistBackups.length, 0);

    await replaceState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'driveBack02', addedAt: 2 }],
          currentIndex: 0,
          revision: 2,
        },
      },
      listOrder: ['default'],
    });
    assert.strictEqual((await pushLocalDriveSyncNow({ interactive: false })).pushed, true);
    assert.deepStrictEqual(
      driveMock.payload.playlistBackups[0].state.lists.default.queue.map((entry) => entry.id),
      ['driveBack01']
    );

    await replaceState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'driveBack03', addedAt: 3 }],
          currentIndex: 0,
          revision: 3,
        },
      },
      listOrder: ['default'],
    });
    assert.strictEqual((await pushLocalDriveSyncNow({ interactive: false })).pushed, true);
    assert.deepStrictEqual(
      driveMock.payload.playlistBackups.map((snapshot) => snapshot.state.lists.default.queue[0].id),
      ['driveBack02', 'driveBack01']
    );

    const restored = await restoreDrivePlaylistBackup({ offset: 1, interactive: false });
    const state = await getState();
    assert.strictEqual(restored.restored, true);
    assert.deepStrictEqual(state.lists.default.queue.map((entry) => entry.id), ['driveBack02']);
    assert.deepStrictEqual(
      driveMock.payload.playlistBackups.map((snapshot) => snapshot.state.lists.default.queue[0].id),
      ['driveBack03', 'driveBack01']
    );
    assert.ok(chromeMock.stores.local[DRIVE_SYNC_LOCAL_META_STORAGE_KEY].playlistBackupCount);
    const selectedHash = driveMock.payload.playlistBackups[1].manifest.hash;
    const status = await optionsHandlers['sync:getStatus']({ refreshRemote: true });
    assert.strictEqual(status.drive.playlistBackups[1].hash, selectedHash);
    assert.strictEqual(status.drive.playlistBackups[1].videoCount, 1);
    const missingVersion = await restoreDrivePlaylistBackup({ hash: 'missing-version', interactive: false });
    assert.strictEqual(missingVersion.restored, false);
    const exactVersion = await restoreDrivePlaylistBackup({ hash: selectedHash, offset: 1, interactive: false });
    assert.strictEqual(exactVersion.restored, true);
    assert.deepStrictEqual((await getState()).lists.default.queue.map((entry) => entry.id), ['driveBack01']);
    console.log('Drive playlist sync keeps backup versions and restores version -1');
  } finally {
    driveMock.restore();
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  const driveMock = installDriveFetchMock();
  try {
    await replaceState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'sharedBase1', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    assert.strictEqual((await pushLocalDriveSyncNow({ interactive: false })).pushed, true);

    await addVideos([{ id: 'localOnly1', addedAt: 2 }], 'default');

    const remoteSnapshot = buildSyncSnapshot(
      {
        lists: {
          default: {
            id: 'default',
            name: 'Основной',
            freeze: false,
            queue: [
              { id: 'sharedBase1', addedAt: 1 },
              { id: 'remoteOnly1', addedAt: 3 },
            ],
            currentIndex: 0,
            revision: 2,
          },
        },
        listOrder: ['default'],
      },
      {
        deviceId: 'drive_other-device',
        updatedAt: Date.now() + 1000,
      }
    );
    driveMock.setPayload({
      version: 1,
      updatedAt: remoteSnapshot.manifest.updatedAt,
      deviceId: 'drive_other-device',
      playlist: {
        manifest: remoteSnapshot.manifest,
        state: remoteSnapshot.state,
      },
      playlistBackups: [],
    });

    const imported = await importDriveSync({ interactive: false });
    const state = await getState();
    assert.strictEqual(imported.playlistImported, false);
    assert.strictEqual(imported.reason, 'local-pending');
    assert.deepStrictEqual(
      state.lists.default.queue.map((entry) => entry.id),
      ['sharedBase1', 'localOnly1']
    );

    const cloudBefore = JSON.stringify(driveMock.payload);
    const localBeforeStatus = JSON.stringify(await getState());
    await optionsHandlers['sync:getStatus']({ refreshRemote: true });
    assert.strictEqual(JSON.stringify(await getState()), localBeforeStatus);
    assert.strictEqual(JSON.stringify(driveMock.payload), cloudBefore);
    await pushLocalPlaylistSyncNow();
    const pushed = await pushLocalDriveSyncNow({ interactive: false });
    assert.strictEqual(pushed.pushed, true);
    assert.strictEqual((await getPlaylistSyncStatus()).pending, false);
    assert.notStrictEqual(JSON.stringify(driveMock.payload), cloudBefore);
    assert.deepStrictEqual(
      (await getState()).lists.default.queue.map((entry) => entry.id),
      ['sharedBase1', 'remoteOnly1', 'localOnly1']
    );
    assert.strictEqual(driveMock.payload.playlistBackups.length, 1);
    assert.strictEqual(driveMock.payload.playlistBackups[0].manifest.hash, remoteSnapshot.hash);
    await addVideos([{ id: 'keepLocal01', addedAt: 4 }], 'default');
    const forced = await pushLocalDriveSyncNow({ force: true, interactive: false });
    assert.strictEqual(forced.pushed, true);
    assert.ok(driveMock.payload.playlist.state.lists.default.queue.some((entry) => entry.id === 'keepLocal01'));
    assert.ok(driveMock.payload.playlistBackups.some((snapshot) => snapshot.manifest.hash === remoteSnapshot.hash));
    console.log('Diverged devices merge once and preserve the previous cloud version');
  } finally {
    driveMock.restore();
    chromeMock.restore();
  }
}
