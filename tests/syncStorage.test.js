// Playlist sync storage tests. Covers local sync metadata and pending Drive pushes.
import assert from 'assert';
import {
  addVideos,
  removeList, replaceState, getListStorageKey,
  buildSyncSnapshot,
  buildSyncState,
  getState,
  importPlaylistSyncSnapshot,
  pushLocalPlaylistSyncNow,
  recordPlaylistSyncError,
  recordImportedPlaylistSyncSnapshot,
  setCurrentVideo,
  SYNC_LOCAL_META_STORAGE_KEY,
} from '../src/store/index.js';

function installChromeStorageMock() {
  const stores = { local: {}, sync: {} };
  const alarms = [];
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
    alarms: { create: (name, info) => alarms.push({ name, info }) },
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
  return { stores, alarms, restore: () => delete globalThis.chrome };
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const snapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'driveSync01', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    await importPlaylistSyncSnapshot(
      {
        state: snapshot.state,
        hash: snapshot.hash,
        updatedAt: snapshot.manifest.updatedAt,
      },
      { force: true }
    );
    const meta = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY];
    assert.strictEqual(meta.remoteHash, snapshot.hash);
    const pushed = await pushLocalPlaylistSyncNow();
    assert.strictEqual(pushed.pushed, true);
    assert.strictEqual(pushed.reason, 'drive-pending');
    assert.deepStrictEqual(Object.keys(chromeMock.stores.sync), []);
    assert.strictEqual(chromeMock.alarms.length, 1);
    console.log('playlist changes mark Drive sync pending without storage.sync writes');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  const originalNow = Date.now;
  try {
    let now = 1_000_000;
    Date.now = () => now;
    await addVideos([{ id: 'debounce001', addedAt: 1 }], 'default');
    const firstFlushAt = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY].flushAfter;

    now += 5_000;
    await addVideos([{ id: 'debounce002', addedAt: 2 }], 'default');
    assert.strictEqual(
      chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY].localHash,
      undefined
    );
    let secondFlushAt = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY].flushAfter;
    for (let attempt = 0; attempt < 20 && secondFlushAt !== 1_020_000; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      secondFlushAt = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY].flushAfter;
    }

    assert.strictEqual(firstFlushAt, 1_015_000);
    assert.strictEqual(secondFlushAt, 1_020_000);
    assert.strictEqual(chromeMock.alarms.at(-1).info.when, secondFlushAt);
    console.log('playlist sync debounce restarts without fingerprinting active edits');
  } finally {
    Date.now = originalNow;
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    await addVideos([{ id: 'retryPush01', addedAt: 1 }], 'default');
    const ready = await pushLocalPlaylistSyncNow();
    assert.strictEqual(ready.pushed, true);
    await recordPlaylistSyncError(new Error('Drive unavailable'));
    const meta = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY];
    assert.strictEqual(meta.pending, true);
    assert.ok(meta.flushAfter > Date.now());
    assert.strictEqual(chromeMock.alarms.length >= 2, true);
    console.log('failed Drive pushes keep pending state scheduled for retry');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const remoteState = buildSyncState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'remoteOnly1', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    const snapshot = buildSyncSnapshot(remoteState);
    await recordImportedPlaylistSyncSnapshot({
      state: remoteState,
      hash: snapshot.hash,
      updatedAt: snapshot.manifest.updatedAt,
    }, remoteState);
    const meta = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY];
    assert.strictEqual(meta.pending, false);
    assert.strictEqual(meta.remoteHash, snapshot.hash);
    assert.strictEqual(chromeMock.alarms.length, 0);
    console.log('drive playlist imports without local conflicts become synced baseline');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const staleSnapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'raceLocal1', addedAt: 1000 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
      currentListId: 'default',
      currentVideoId: null,
    }, { updatedAt: 1000 });
    await importPlaylistSyncSnapshot({
      state: staleSnapshot.state,
      hash: staleSnapshot.hash,
      updatedAt: staleSnapshot.manifest.updatedAt,
    }, { force: true });
    await setCurrentVideo('raceLocal1', 'default');
    const remoteSnapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'raceRemote', addedAt: 2000 }],
          currentIndex: 0,
          revision: 2,
        },
      },
      listOrder: ['default'],
    }, { updatedAt: 2000 });
    const imported = await importPlaylistSyncSnapshot({
      state: remoteSnapshot.state,
      hash: remoteSnapshot.hash,
      updatedAt: remoteSnapshot.manifest.updatedAt,
    });
    const state = await getState();
    assert.strictEqual(imported.imported, true);
    assert.strictEqual(chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY].pending, false);
    assert.deepStrictEqual(
      state.lists.default.queue.map((entry) => entry.id),
      ['raceRemote']
    );
    console.log('playback selection alone cannot block a remote deletion');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const staleSnapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'staleLocal1', addedAt: 1000 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    }, { updatedAt: 1000 });
    await importPlaylistSyncSnapshot({
      state: staleSnapshot.state,
      hash: staleSnapshot.hash,
      updatedAt: staleSnapshot.manifest.updatedAt,
    }, { force: true });
    const remoteSnapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'remoteFresh', addedAt: 2000 }],
          currentIndex: 0,
          revision: 2,
        },
      },
      listOrder: ['default'],
    }, { updatedAt: 2000 });
    const imported = await importPlaylistSyncSnapshot({
      state: remoteSnapshot.state,
      hash: remoteSnapshot.hash,
      updatedAt: remoteSnapshot.manifest.updatedAt,
    });
    const state = await getState();
    assert.strictEqual(imported.imported, true);
    assert.deepStrictEqual(
      state.lists.default.queue.map((entry) => entry.id),
      ['remoteFresh']
    );
    console.log('newer Drive imports replace stale local queues instead of merging them');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const remoteSnapshot = buildSyncSnapshot({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [],
          currentIndex: null,
          revision: 0,
        },
        imported: {
          id: 'imported',
          name: 'Imported',
          freeze: false,
          queue: [{ id: 'remoteOnly2', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default', 'imported'],
      currentListId: 'imported',
      currentVideoId: 'remoteOnly2',
    });
    const imported = await importPlaylistSyncSnapshot({
      state: remoteSnapshot.state,
      hash: remoteSnapshot.hash,
      updatedAt: remoteSnapshot.manifest.updatedAt,
    });
    const meta = chromeMock.stores.local[SYNC_LOCAL_META_STORAGE_KEY];
    assert.strictEqual(imported.imported, true);
    assert.ok(meta.localHash);
    assert.strictEqual(meta.pending, false);
    assert.strictEqual(meta.remoteHash, remoteSnapshot.hash);
    assert.strictEqual(meta.localUpdatedAt, remoteSnapshot.manifest.updatedAt);
    assert.strictEqual(chromeMock.alarms.length, 0);
    console.log('drive playlist imports do not push idle runtime-only hash drift');
  } finally {
    chromeMock.restore();
  }
}

{
  const chromeMock = installChromeStorageMock();
  try {
    const baseState = buildSyncState({
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'sharedVid01', addedAt: 1 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    });
    const baseSnapshot = buildSyncSnapshot(baseState);
    await importPlaylistSyncSnapshot({
      state: baseSnapshot.state,
      hash: baseSnapshot.hash,
      updatedAt: baseSnapshot.manifest.updatedAt,
    }, { force: true });
    await addVideos([{ id: 'localOnly01', addedAt: 2 }], 'default');
    const remoteSnapshot = buildSyncSnapshot({
      ...baseState,
      lists: {
        default: {
          ...baseState.lists.default,
          queue: [
            { id: 'sharedVid01', addedAt: 1 },
            { id: 'remoteOnly1', addedAt: 3 },
          ],
          revision: 2,
        },
      },
    });
    const imported = await importPlaylistSyncSnapshot({
      state: remoteSnapshot.state,
      hash: remoteSnapshot.hash,
      updatedAt: remoteSnapshot.manifest.updatedAt,
    }, { mergePending: true });
    const state = await getState();
    assert.strictEqual(imported.imported, true);
    assert.deepStrictEqual(
      state.lists.default.queue.map((entry) => entry.id),
      ['sharedVid01', 'remoteOnly1', 'localOnly01']
    );
    console.log('pending playlist Drive push merges changed remote baseline first');
  } finally {
    chromeMock.restore();
  }
}

{
  const { stores, restore } = installChromeStorageMock();
  try {
    await replaceState({
      currentListId: 'default',
      currentVideoId: 'playing0001',
      lists: {
        default: { queue: [{ id: 'playing0001' }] },
        extra: { queue: [{ id: 'playing0001' }, { id: 'transfer001' }] },
      },
    });
    const local = globalThis.chrome.storage.local;
    const set = local.set;
    local.set = async () => { throw new Error('quota'); };
    await assert.rejects(removeList('extra'), /quota/);
    assert.strictEqual(stores.local[getListStorageKey('extra')].queue.length, 2);
    local.set = set;
    await removeList('extra');
    // A new storage object bypasses the service worker's in-memory cache.
    globalThis.chrome.storage.local = { ...local };
    const state = await getState();
    assert.strictEqual(state.currentVideoId, 'playing0001');
    assert.strictEqual(state.lists.extra, undefined);
    assert.deepStrictEqual(state.lists.default.queue.map(({ id }) => id),
      ['playing0001', 'transfer001']);
    console.log('list transfer survives reload and a failed write preserves the source');
  } finally {
    restore();
  }
}
