import assert from 'assert';
import { makePlaylistBaseline } from '../src/store/state/syncBaseline.js';
import { buildSyncState, mergeSyncStatesConservatively } from '../src/store/index.js';

{
  const merged = mergeSyncStatesConservatively(
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [
            { id: 'sharedVid01', title: 'Shared' },
            { id: 'localAdd001', title: 'Local add' },
          ],
          currentIndex: 1,
          revision: 2,
        },
      },
      listOrder: ['default'],
      autoCollect: {
        lastRunAt: 1000,
        lastAdded: 1,
        lastFetched: 1,
        nextAutoCollectAt: 2000,
        seenIds: ['localAdd001'],
      },
      videoProgress: {
        localAdd001: { percent: 40, updatedAt: 2000 },
      },
    },
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [
            { id: 'sharedVid01', title: 'Shared' },
            { id: 'remoteAdd01', title: 'Remote add' },
          ],
          currentIndex: 1,
          revision: 3,
        },
      },
      listOrder: ['default'],
      autoCollect: {
        lastRunAt: 5000,
        lastAdded: 2,
        lastFetched: 3,
        nextAutoCollectAt: 7000,
        seenIds: ['remoteAdd01'],
      },
      videoProgress: {
        sharedVid01: { percent: 80, updatedAt: 3000 },
      },
    }
  );
  assert.deepStrictEqual(
    merged.lists.default.queue.map((entry) => entry.id),
    ['sharedVid01', 'remoteAdd01', 'localAdd001']
  );
  assert.strictEqual(merged.lists.default.currentIndex, 1);
  assert.strictEqual(merged.autoCollect.lastRunAt, 5000);
  assert.deepStrictEqual(
    new Set(merged.autoCollect.seenIds),
    new Set(['remoteAdd01', 'localAdd001'])
  );
  assert.strictEqual(merged.videoProgress.localAdd001.percent, 40);
  assert.strictEqual(merged.videoProgress.sharedVid01.percent, 80);
  console.log('playlist sync conflict merge keeps local and remote data');
}

{
  const merged = mergeSyncStatesConservatively(
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [
            { id: 'watched001A', title: 'Already watched', addedAt: 1000 },
            { id: 'localKeep01', title: 'Local keep', addedAt: 2000 },
          ],
          currentIndex: 0,
          revision: 3,
        },
      },
      listOrder: ['default'],
    },
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'remoteKeep1', title: 'Remote keep', addedAt: 3000 }],
          currentIndex: 0,
          revision: 4,
        },
      },
      listOrder: ['default'],
      videoProgress: {
        watched001A: { percent: 100, updatedAt: 5000 },
      },
    }
  );
  assert.deepStrictEqual(
    merged.lists.default.queue.map((entry) => entry.id),
    ['remoteKeep1', 'localKeep01']
  );
  console.log('playlist sync conflict merge does not resurrect watched default videos');
}

{
  const merged = mergeSyncStatesConservatively(
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'removed001', title: 'Old local', addedAt: 1000 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    },
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [],
          currentIndex: null,
          revision: 2,
        },
      },
      listOrder: ['default'],
      queueRemovals: [{
        id: 'removed001',
        listId: 'default',
        removedAt: 5000,
      }],
    }
  );
  assert.deepStrictEqual(merged.lists.default.queue, []);
  assert.deepStrictEqual(merged.queueRemovals, [{
    id: 'removed001',
    listId: 'default',
    removedAt: 5000,
  }]);
  console.log('playlist sync conflict merge respects compact queue removals');
}

{
  const merged = mergeSyncStatesConservatively(
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'readd00001', title: 'Re-added local', addedAt: 6000 }],
          currentIndex: 0,
          revision: 3,
        },
      },
      listOrder: ['default'],
      queueRemovals: [{
        id: 'readd00001',
        listId: 'default',
        removedAt: 5000,
      }],
    },
    {
      lists: {
        default: {
          id: 'default',
          name: 'Основной',
          freeze: false,
          queue: [{ id: 'readd00001', title: 'Old remote', addedAt: 1000 }],
          currentIndex: 0,
          revision: 1,
        },
      },
      listOrder: ['default'],
    }
  );
  assert.deepStrictEqual(
    merged.lists.default.queue.map((entry) => `${entry.id}:${entry.addedAt}`),
    ['readd00001:6000']
  );
  console.log('playlist sync merge keeps explicit re-adds newer than removals');
}

{
  const localDeleted = {
    lists: {
      default: {
        id: 'default',
        name: 'Основной',
        freeze: false,
        queue: [],
        currentIndex: null,
        revision: 2,
      },
    },
    listOrder: ['default'],
    deletedHistory: [{
      id: 'deletedVid1',
      addedAt: 1000,
      deletedAt: 5000,
      listId: 'default',
    }],
  };
  const remoteOlder = {
    lists: {
      default: {
        id: 'default',
        name: 'Основной',
        freeze: false,
        queue: [{ id: 'deletedVid1', addedAt: 1000 }],
        currentIndex: 0,
        revision: 1,
      },
      archive: {
        id: 'archive',
        name: 'Archive',
        freeze: true,
        queue: [{ id: 'deletedVid1', addedAt: 1000 }],
        currentIndex: 0,
        revision: 1,
      },
    },
    listOrder: ['default', 'archive'],
  };
  const remoteReadded = {
    ...remoteOlder,
    lists: {
      default: {
        ...remoteOlder.lists.default,
        queue: [{ id: 'deletedVid1', addedAt: 6000 }],
      },
    },
  };
  const mergedOlder = mergeSyncStatesConservatively(localDeleted, remoteOlder);
  const mergedReadded = mergeSyncStatesConservatively(localDeleted, remoteReadded);
  assert.deepStrictEqual(mergedOlder.lists.default.queue, []);
  assert.deepStrictEqual(
    mergedOlder.lists.archive.queue.map((entry) => entry.id),
    ['deletedVid1']
  );
  assert.deepStrictEqual(
    mergedReadded.lists.default.queue.map((entry) => entry.id),
    ['deletedVid1']
  );
  console.log('playlist sync conflict merge respects delete tombstones');
}

{
  const merged = mergeSyncStatesConservatively(
    {
      lists: {
        default: { id: 'default', queue: [], revision: 0 },
      },
      listOrder: ['default'],
      deletedLists: { obsolete: 5000 },
    },
    {
      lists: {
        default: { id: 'default', queue: [], revision: 0 },
        obsolete: { id: 'obsolete', name: 'Old list', queue: [], revision: 2 },
      },
      listOrder: ['default', 'obsolete'],
    }
  );
  assert.strictEqual(merged.lists.obsolete, undefined);
  assert.strictEqual(merged.deletedLists.obsolete, 5000);
  assert.deepStrictEqual(merged.listOrder, ['default']);
  console.log('playlist sync tombstones prevent deleted lists from returning');
}

{
  const id = 'watched0001';
  const original = buildSyncState({});
  const collected = buildSyncState({
    lists: { default: { queue: [{ id, addedAt: 999 }, { id: 'unrelated01', addedAt: 1 }] } },
  });
  const watched = buildSyncState({ history: [{ id, listId: 'default', watchedAt: 2, addedAt: 1 }] });
  const merge = base => mergeSyncStatesConservatively(collected, watched, makePlaylistBaseline(base))
    .lists.default.queue.map(entry => entry.id);
  assert.deepStrictEqual(merge(original), ['unrelated01']);
  assert.deepStrictEqual(merge(watched), [id, 'unrelated01']);
  console.log('A new watch event beats concurrent collection, but allows a subsequent re-add');
}
