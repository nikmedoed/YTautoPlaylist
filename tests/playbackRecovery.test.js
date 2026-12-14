import assert from 'assert';
import { replaceState, getState } from '../src/store/index.js';
import { installChromeStorageMock } from './chromeStorageMock.js';

{
  const { restore } = installChromeStorageMock();
  try {
    const { playbackHandlers } = await import('../src/background/handlers/playback.js');
    const { markVideoWatched, restoreWithoutPlaying, removalCandidates } =
      await import('../src/store/index.js');
    const ids = Array.from({ length: 51 }, (_, i) => 'video' + String(i).padStart(6, '0'));
    await replaceState({
      currentListId: 'default', currentVideoId: ids[0], currentTabId: 12,
      lists: { default: { queue: ids.map(id => ({ id })), currentIndex: 0 } },
    });
    const before = await getState();
    for (const videoId of ids) {
      const result = await playbackHandlers['player:videoUnavailable'](
        { videoId, reason: 'MEDIA_ERROR_2' }, { tab: { id: 12 } });
      assert.strictEqual(result.skipped, false);
    }
    assert.deepStrictEqual(await getState(), before);
    for (const id of ids.slice(0, 50)) await markVideoWatched(id);
    globalThis.chrome.storage.local = { ...globalThis.chrome.storage.local };
    const lost = await getState();
    assert.strictEqual(lost.history.length, 50);
    const { buildPresentationState, watchedEntries } = await import('../src/store/index.js');
    assert.strictEqual(buildPresentationState(lost).history.length, 10);
    assert.strictEqual(watchedEntries(lost).length, 50);
    assert.strictEqual(removalCandidates(lost).length, 50);
    const recent = await restoreWithoutPlaying([{ id: ids[49], listId: 'default' }], [], true);
    assert.strictEqual(recent.currentVideoId, ids[50]);
    assert.strictEqual(recent.currentTabId, 12);
    assert.strictEqual(recent.lists.default.currentIndex, 0);
    assert.strictEqual(removalCandidates(recent).length, 49);
    const recovered = await restoreWithoutPlaying(removalCandidates(lost));
    assert.strictEqual(recovered.currentVideoId, ids[50]);
    assert.strictEqual(recovered.currentTabId, 12);
    assert.strictEqual(recovered.lists.default.queue.length, 51);
    assert.deepStrictEqual(new Set(recovered.lists.default.queue.map(v => v.id)), new Set(ids));
    assert.strictEqual(removalCandidates(recovered).length, 0);
    assert.deepStrictEqual(recovered.videoProgress, {});
    console.log('Playback errors preserve all entries and 50 removals recover without playback');
  } finally {
    restore();
  }
}

{
  const { restore } = installChromeStorageMock();
  try {
    const { playbackHandlers } = await import('../src/background/handlers/playback.js');
    const { confirmsMissingVideo } = await import('../src/missingVideo.js');
    for (const text of ['Видео недоступно\nЭто видео удалено пользователем.',
      'Video unavailable\nThis video has been removed by the uploader.',
      'This video no longer exists.', 'Автор удалил видео.']) {
      assert.ok(confirmsMissingVideo(text), text);
    }
    const videoId = 'missing0001';
    const next = 'playing0001';
    const queue = [{ id: videoId }, { id: next }];
    await replaceState({ currentListId: 'default', currentTabId: 42, currentVideoId: videoId,
      lists: { default: { queue, currentIndex: 0 }, other: { queue } } });
    let url = 'https://www.youtube.com/watch?v=' + videoId;
    const updates = [];
    globalThis.chrome.tabs = {
      get: async id => ({ id, url }),
      update: async (id, data) => updates.push([id, data.url]),
    };
    globalThis.chrome.runtime = { sendMessage: async () => {} };
    const report = (reason, id = 42, listId = 'default') =>
      playbackHandlers['player:confirmedMissing']({ videoId, listId, reason }, { tab: { id } });
    const before = await getState();
    for (const text of ['Видео недоступно', 'Video unavailable', 'This video is private',
      'MEDIA_ERROR_2', 'Проверьте подключение', 'Произошла ошибка. Повторите попытку позже.']) {
      await report(text);
    }
    const reason = 'Это видео удалено.';
    await report(reason, 43);
    await report(reason, 42, 'other');
    url = 'https://www.youtube.com/watch?v=' + next;
    await report(reason);
    assert.deepStrictEqual(await getState(), before);
    url = 'https://www.youtube.com/watch?v=' + videoId;
    await report(reason);
    await report(reason);
    const after = await getState();
    assert.strictEqual(after.currentVideoId, next);
    assert.strictEqual(after.lists.other.queue.length, 2);
    assert.strictEqual(after.lists.default.queue.length, 1);
    assert.strictEqual(after.deletedHistory[0].id, videoId);
    assert.strictEqual(after.history.length, 0);
    assert.deepStrictEqual(after.videoProgress, {});
    assert.deepStrictEqual(updates, [[42, 'https://www.youtube.com/watch?v=' + next]]);
    console.log('Only explicit removal on the owning tab advances once, without marking watched');
  } finally {
    restore();
  }
}

{
  const { restore } = installChromeStorageMock();
  try {
    const { queueHandlers } = await import('../src/background/handlers/queue.js');
    globalThis.chrome.runtime = { sendMessage: async () => {} };
    const history = Array.from({ length: 205 }, (_, i) => ({
      id: 'watch' + String(i).padStart(6, '0'), listId: 'default', watchedAt: 5000 - i,
      title: 'Episode ' + i, channelTitle: 'Channel', thumbnail: 'cover.jpg',
    }));
    await replaceState({
      lists: { default: { queue: [{ id: 'playing0001' }], currentIndex: 0 } },
      currentListId: 'default', currentVideoId: 'playing0001', currentTabId: 12,
      history, queueRemovals: [{ id: 'deleted0001', listId: 'default', removedAt: 6000 }],
    });
    globalThis.chrome.storage.local = { ...globalThis.chrome.storage.local };
    const { entries } = await queueHandlers['playlist:watchedHistory']();
    assert.equal(entries.length, 200);
    assert.equal(entries[199].title, 'Episode 199');
    assert.equal(entries[199].channelTitle, 'Channel');
    assert.equal(entries[199].thumbnail, 'cover.jpg');
    assert.ok(!entries.some(item => item.id === 'deleted0001'));
    const stale = { ...entries[199], watchedAt: 999 };
    assert.equal((await queueHandlers['playlist:restoreWatched']({ entries: [stale] })).present, 0);
    await queueHandlers['playlist:restoreWatched']({ entries: [entries[199]] });
    const state = await getState();
    assert.equal(state.lists.default.queue[1].title, 'Episode 199');
    assert.equal(state.currentVideoId, 'playing0001');
    assert.equal(state.currentTabId, 12);
    assert.equal(state.history.length, 199);
    await replaceState({ ...state, history: [history[199], ...state.history],
      queueRemovals: [{ id: history[199].id, listId: 'default', removedAt: 9000 }] });
    const watched = await queueHandlers['playlist:watchedHistory']();
    assert.equal(watched.entries.length, 199);
    assert.ok(!watched.entries.some(item => item.id === history[199].id));
    assert.deepStrictEqual((await queueHandlers['playlist:removalLog']()).entries, []);
    console.log('Watched history keeps 200 cards separately and restores older entries without playback');
  } finally {
    restore();
  }
}

{
  const { restore } = installChromeStorageMock();
  try {
    const { queueHandlers } = await import('../src/background/handlers/queue.js');
    const { buildPresentationState, buildSyncState } = await import('../src/store/index.js');
    globalThis.chrome.runtime = { sendMessage: async () => {} };
    const events = Array.from({ length: 2000 }, (_, i) => ({
      id: 'event' + String(i).padStart(6, '0'), listId: 'default',
      title: 'Episode ' + i, removedAt: 10000 - i, kind: 'watched',
    }));
    events[1999].kind = 'moved';
    events[1998].kind = 'deleted';
    events[1997].kind = undefined;
    events[1996].kind = undefined;
    events[1995].listId = 'other';
    await replaceState({
      currentListId: 'default', lists: { default: { queue: [] }, other: { queue: [] } },
      queueRemovals: events,
      videoProgress: { [events[1996].id]: { updatedAt: events[1996].removedAt, percent: 100 } },
    });
    globalThis.chrome.storage.local = { ...globalThis.chrome.storage.local };
    const state = await getState();
    assert.equal(buildSyncState(state).queueRemovals[1998].kind, 'deleted');
    const { entries } = await queueHandlers['playlist:queueHistory']();
    assert.equal(entries.length, 1999);
    assert.equal(entries.filter(item => item.kind === 'deleted').length, 1);
    assert.equal(entries.filter(item => item.kind === 'legacy').length, 1);
    assert.equal(entries.find(item => item.id === events[1996].id).kind, 'watched');
    assert.equal(buildPresentationState(state).history.length, 10);
    const result = await queueHandlers['playlist:restoreWatched']({ entries: entries.slice(0, 50) });
    assert.equal(result.present, 50);
    const next = buildPresentationState(await getState());
    assert.equal(next.history[0].title, 'Episode 50');
    assert.equal(next.history.length, 10);
    assert.equal(next.deletedHistory[0].title, 'Episode 1998');
    assert.equal(next.legacyHistoryCount, 1);
    console.log('2000 events: after restoring 50, popup continues with 51, independent of deleted and moved entries');
  } finally {
    restore();
  }
}
