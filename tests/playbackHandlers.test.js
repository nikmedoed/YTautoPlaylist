// Background playback handler tests. Covers tab ownership adoption for videos already present in extension lists.
import assert from 'assert';
import { playbackHandlers } from '../src/background/handlers/playback.js';
import {
  getState,
  replaceState,
} from '../src/store/index.js';

globalThis.chrome = {
  runtime: {
    sendMessage: async () => {},
  },
  tabs: {
    sendMessage: async () => ({ hasVideo: false, playing: false }),
  },
};

await replaceState({
  lists: {
    default: {
      id: 'default',
      name: 'Main',
      freeze: false,
      queue: [{ id: 'oldVideo001', title: 'Old' }],
      currentIndex: 0,
      revision: 0,
    },
    later: {
      id: 'later',
      name: 'Later',
      freeze: false,
      queue: [{ id: 'GvPJS96I4BU', title: 'Listed video' }],
      currentIndex: 0,
      revision: 0,
    },
  },
  listOrder: ['default', 'later'],
  currentListId: 'default',
  currentVideoId: 'oldVideo001',
  currentTabId: null,
});

const response = await playbackHandlers['player:videoStarted'](
  { videoId: 'GvPJS96I4BU' },
  { tab: { id: 321 } }
);
const state = await getState();

assert.strictEqual(response.controlled, true);
assert.strictEqual(state.currentListId, 'later');
assert.strictEqual(state.currentVideoId, 'GvPJS96I4BU');
assert.strictEqual(state.currentTabId, 321);
console.log('playback adopts a listed video when no live tab owns playback');

await replaceState({
  lists: {
    default: {
      id: 'default',
      name: 'Main',
      freeze: false,
      queue: [{ id: 'oldVideo001', title: 'Old' }],
      currentIndex: 0,
      revision: 0,
    },
    later: {
      id: 'later',
      name: 'Later',
      freeze: false,
      queue: [{ id: 'GvPJS96I4BU', title: 'Listed video' }],
      currentIndex: 0,
      revision: 0,
    },
  },
  listOrder: ['default', 'later'],
  currentListId: 'default',
  currentVideoId: 'oldVideo001',
  currentTabId: 111,
});

globalThis.chrome.tabs.sendMessage = async (tabId, message) => {
  assert.strictEqual(tabId, 111);
  assert.strictEqual(message.type, 'player:getPlaybackStatus');
  return { hasVideo: true, playing: true };
};

const rejected = await playbackHandlers['player:videoStarted'](
  { videoId: 'GvPJS96I4BU' },
  { tab: { id: 222 } }
);
const stateAfterReject = await getState();

assert.strictEqual(rejected.controlled, false);
assert.strictEqual(rejected.reason, 'OTHER_TAB_OWNS_PLAYBACK');
assert.strictEqual(stateAfterReject.currentListId, 'default');
assert.strictEqual(stateAfterReject.currentVideoId, 'oldVideo001');
assert.strictEqual(stateAfterReject.currentTabId, 111);
console.log('playback rejects manual-add adoption while another tab is playing');

await replaceState({
  lists: {
    default: {
      id: 'default',
      name: 'Main',
      freeze: false,
      queue: [
        { id: 'oldVideo001', title: 'Old' },
        { id: 'nextVideo01', title: 'Next' },
        { id: 'lastVideo01', title: 'Last' },
        { id: 'extraVideo1', title: 'Extra' },
      ],
      currentIndex: 0,
      revision: 0,
    },
  },
  listOrder: ['default'],
  currentListId: 'default',
  currentVideoId: 'oldVideo001',
  currentTabId: 111,
  autoCollect: { nextAutoCollectAt: Date.now() + 60_000 },
});

const nextWithoutVideo = await playbackHandlers['playlist:playNext'](
  { tabId: 111 },
  {}
);
const stateAfterNoId = await getState();

assert.strictEqual(nextWithoutVideo.handled, false);
assert.strictEqual(nextWithoutVideo.reason, 'INVALID_VIDEO');
assert.strictEqual(stateAfterNoId.currentVideoId, 'oldVideo001');
assert.deepStrictEqual(
  stateAfterNoId.lists.default.queue.map((entry) => entry.id),
  ['oldVideo001', 'nextVideo01', 'lastVideo01', 'extraVideo1']
);
console.log('play next commands without a video id are rejected');

const endedWithoutVideo = await playbackHandlers['player:videoEnded'](
  {},
  { tab: { id: 111 } }
);
const stateAfterBadEnded = await getState();

assert.strictEqual(endedWithoutVideo.handled, false);
assert.strictEqual(endedWithoutVideo.reason, 'INVALID_VIDEO');
assert.strictEqual(stateAfterBadEnded.currentVideoId, 'oldVideo001');
console.log('video-ended events without a video id are rejected');

const navigations = [];
globalThis.chrome.tabs.get = async (id) => ({
  id,
  url: 'https://www.youtube.com/watch?v=oldVideo001',
});
globalThis.chrome.tabs.update = async (id, update) => {
  navigations.push(update.url);
  return { id, url: update.url };
};

const sourceTab = { tab: { id: 111 } };
globalThis.chrome.tabs.sendMessage = async () => ({ hasVideo: true, playing: false });
const endedInOtherTab = await playbackHandlers['player:videoEnded'](
  { videoId: 'oldVideo001' },
  { tab: { id: 222 } }
);
assert.strictEqual(endedInOtherTab.reason, 'OTHER_TAB_OWNS_PLAYBACK');

const ended = () => playbackHandlers['player:videoEnded'](
  { videoId: 'oldVideo001' },
  sourceTab
);
const getYouTubeTab = globalThis.chrome.tabs.get;
globalThis.chrome.tabs.get = async (id) => ({
  ...await getYouTubeTab(id),
  pendingUrl: 'https://example.org/watch?v=oldVideo001',
});
assert.strictEqual((await ended()).reason, 'STALE_VIDEO_END');
assert.strictEqual((await getState()).currentVideoId, 'oldVideo001');
globalThis.chrome.tabs.get = getYouTubeTab;
const results = await Promise.all([ended(), ended()]);
assert.deepStrictEqual(results.map((result) => result.nextVideoId), ['nextVideo01', 'nextVideo01']);
const duplicate = await ended();
const stateAfterAdvance = await getState();

assert.strictEqual(duplicate.reason, 'STALE_VIDEO_END');
assert.deepStrictEqual(navigations, ['https://www.youtube.com/watch?v=nextVideo01']);
assert.ok(results.every((response) => response.navigated));
assert.strictEqual(stateAfterAdvance.currentVideoId, 'nextVideo01');
assert.deepStrictEqual(stateAfterAdvance.history.map((entry) => entry.id), ['oldVideo001']);
console.log('concurrent and late end events advance only the completed video');

let tabVideoId = 'lastVideo01';
globalThis.chrome.tabs.get = async (id) => ({
  id,
  url: `https://www.youtube.com/watch?v=${tabVideoId}`,
});
assert.strictEqual((await playbackHandlers['player:videoEnded'](
  { videoId: 'nextVideo01' }, sourceTab
)).reason, 'STALE_VIDEO_END');
assert.strictEqual((await getState()).currentVideoId, 'nextVideo01');

const start = (videoId) => playbackHandlers['player:videoStarted']({ videoId }, sourceTab);
const finish = (videoId) => playbackHandlers['player:videoEnded']({ videoId }, sourceTab);
// The active tab has changed video while the store still points at a previous item.
const manualEnd = await finish('lastVideo01');
assert.strictEqual(manualEnd.handled, true);
assert.strictEqual(manualEnd.nextVideoId, 'extraVideo1');

tabVideoId = 'extraVideo1';
assert.strictEqual((await finish(tabVideoId)).handled, false);
const completed = await getState();
assert.strictEqual(completed.currentVideoId, null);
assert.deepStrictEqual(completed.lists.default.queue.map((entry) => entry.id), ['nextVideo01']);
assert.deepStrictEqual(navigations, [
  'https://www.youtube.com/watch?v=nextVideo01',
  'https://www.youtube.com/watch?v=extraVideo1',
]);
const outsideQueue = await start('outside0001');
assert.strictEqual(outsideQueue.controlled, false);
assert.strictEqual(outsideQueue.ownsQueue, true);
console.log('manual navigation advances from the chosen video and never wraps to a skipped entry');

const { reportVideoEnd } = await import('../src/content/playback/reportVideoEnd.js');
let attempts = 0;
const recovered = await reportVideoEnd(() => {
  attempts++;
  if (attempts === 1) return null;
  if (attempts === 2) return { error: 'temporary failure' };
  return { handled: true, nextVideoId: 'nextVideo01' };
}, () => true);
assert.strictEqual(recovered.nextVideoId, 'nextVideo01');
assert.strictEqual(attempts, 3);
let current = true;
await reportVideoEnd(() => {
  attempts++;
  current = false;
  return null;
}, () => current);
assert.strictEqual(attempts, 4);
const terminal = await reportVideoEnd(() => {
  attempts++;
  return { handled: false, reason: 'OTHER_TAB_OWNS_PLAYBACK' };
}, () => true);
assert.strictEqual(terminal.reason, 'OTHER_TAB_OWNS_PLAYBACK');
assert.strictEqual(attempts, 5);
console.log('video end retries transport failures only while the source is current');
