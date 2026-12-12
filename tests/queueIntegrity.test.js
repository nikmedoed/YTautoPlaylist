import assert from 'node:assert/strict';
import {
  addVideos, appendVideos, consumePendingNotifications, getState,
  markVideoWatched, moveVideoToList, moveVideosToList, postponeVideo,
  removeList, removeVideos, replaceState,
} from '../src/store/index.js';

const shared = { id: 'duplicate01' };
const second = { id: 'duplicate02' };
await replaceState({
  lists: {
    default: { queue: [shared, second] },
    source: { queue: [shared, second] },
    target: { queue: [] },
  },
});
await moveVideosToList([shared.id, second.id], 'target', 'source');
await moveVideoToList(shared.id, 'default', 'source');
await markVideoWatched(shared.id, { listId: 'source' });
await postponeVideo(shared.id, { listId: 'source' });
await assert.rejects(addVideos([shared], 'missing'), /not found/);
await assert.rejects(removeList('target', { targetListId: 'missing' }), /not found/);
await assert.rejects(removeList('target', { targetListId: 'target' }), /itself/);
const state = await getState();
for (const id of ['default', 'target']) {
  assert.deepEqual(state.lists[id].queue.map((v) => v.id), [shared.id, second.id]);
}
assert.equal(state.lists.source.queue.length, 0);
assert.equal(state.history.length, 0);
console.log('explicit list actions never fall back to another copy of the video');

const [first, , next] = await Promise.all([
  consumePendingNotifications(),
  addVideos([{ id: 'parallel001' }]),
  consumePendingNotifications(),
]);
assert.deepEqual([...first, ...next].map((note) => note.listId), ['source']);
assert.equal((await getState()).lists.default.queue.at(-1).id, 'parallel001');
assert.deepEqual(await consumePendingNotifications(), []);
console.log('concurrent notification consumers preserve edits and deliver once');

await removeVideos(shared.id, { listId: 'default' });
const results = await Promise.all([
  appendVideos([shared, { id: 'incoming001' }], 'default', { skipSeen: true }),
  appendVideos([{ id: 'incoming001' }], 'default'),
]);
assert.deepEqual(results.map((result) => result.added), [1, 0]);
assert.ok(!(await getState()).lists.default.queue.some((v) => v.id === shared.id));
console.log('collection respects concurrent removals and counts only its own inserts');
