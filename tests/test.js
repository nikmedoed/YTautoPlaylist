// Test runner for the repository. Imports each focused test file so npm test can execute the full lightweight suite.
import assert from 'assert';
import {
  getCollectionFetchStartDate,
  getNewVideos,
} from '../src/youtube-api/videos.js';
import {
  __setCallApi,
} from '../src/youtube-api/transport.js';
import {
  isVideoInPlaylist,
  listChannelPlaylists,
} from '../src/youtube-api/playlists.js';
import { parseVideoId, resolveThumbnailUrl } from '../src/utils.js';
import { applyFilters, getVideoFilterReason, saveFilters } from '../src/filter.js';
import './popupHelpers.test.js';
import './inlineQueueHelpers.test.js';
import './videoCards.test.js';
import './playbackHandlers.test.js';

const calls = [];
__setCallApi(async (path) => {
  calls.push(path);
  if (path === 'playlistItems') {
    const err = new Error('API playlistItems failed');
    err.status = 404;
    err.body = '{"error":{"errors":[{"reason":"playlistNotFound","location":"playlistId"}]}}';
    err.error = { error: { errors: [{ reason: 'playlistNotFound' }] } };
    throw err;
  }
  return { items: [] };
});

const res = await getNewVideos('UUstub');
assert.deepStrictEqual(res, { videos: [], pages: 1 });
assert.deepStrictEqual(calls, ['playlistItems', 'search']);
console.log('getNewVideos falls back to search');

{
  const startDate = new Date('2024-01-03T00:00:00Z');
  assert.strictEqual(
    getCollectionFetchStartDate(startDate).toISOString(),
    '2024-01-01T00:00:00.000Z'
  );
  console.log('collection fetch window keeps a 48h safety overlap');
}

{
  const startDate = new Date('2024-01-01T03:00:00+03:00');
  const captured = [];
  __setCallApi(async (path) => {
    captured.push(path);
    if (path === 'playlistItems') {
      return {
        items: [
          {
            contentDetails: {
              videoId: 'equal',
              videoPublishedAt: '2024-01-01T00:00:00Z',
            },
          },
          {
            contentDetails: {
              videoId: 'after',
              videoPublishedAt: '2024-01-01T00:00:01Z',
            },
          },
        ],
      };
    }
    return { items: [] };
  });
  const { videos } = await getNewVideos('PLtz', startDate);
  assert.deepStrictEqual(captured, ['playlistItems']);
  assert.deepStrictEqual(
    videos.map((video) => video.id),
    ['after']
  );
  assert.strictEqual(videos[0].publishedAt.toISOString(), '2024-01-01T00:00:01.000Z');
  console.log('getNewVideos respects timezone boundaries');
}

{
  const startDate = new Date('2024-01-03T00:00:00Z');
  __setCallApi(async (path) => {
    if (path === 'playlistItems') {
      return {
        items: [
          {
            contentDetails: {
              videoId: 'late',
              videoPublishedAt: '2024-01-02T12:00:00Z',
            },
          },
        ],
      };
    }
    return { items: [] };
  });
  const { videos } = await getNewVideos('PLlate', startDate);
  assert.deepStrictEqual(
    videos.map((video) => video.id),
    []
  );
  console.log('getNewVideos keeps overlap for fetch traversal without widening the logical date cursor');
}

{
  const examples = [
    'https://youtu.be/HxdM7D8rnpw?si=YCLpPQ9ncgQuHKqu',
    'https://www.youtube.com/watch?v=HxdM7D8rnpw&list=PLAYLIST&index=91',
    'https://www.youtube.com/watch?v=hE79n2sUboU',
    'https://youtu.be/hE79n2sUboU?si=zRcgYGQVPYCv2iux'
  ];
  assert.strictEqual(parseVideoId(examples[0]), 'HxdM7D8rnpw');
  assert.strictEqual(parseVideoId(examples[1]), 'HxdM7D8rnpw');
  assert.strictEqual(parseVideoId(examples[2]), 'hE79n2sUboU');
  assert.strictEqual(parseVideoId(examples[3]), 'hE79n2sUboU');
  console.log('parseVideoId handles messy URLs');
}

{
  assert.strictEqual(
    resolveThumbnailUrl({
      thumbnails: {
        default: { url: 'default.jpg' },
        high: { url: 'high.jpg' },
      },
    }),
    'high.jpg'
  );
  assert.strictEqual(
    resolveThumbnailUrl({ thumbnail: { defaultSrc: 'local.png' } }, 'fallback.png'),
    'local.png'
  );
  assert.strictEqual(resolveThumbnailUrl({}, 'fallback.png'), 'fallback.png');
  assert.strictEqual(
    resolveThumbnailUrl({ id: 'HxdM7D8rnpw' }),
    'https://i.ytimg.com/vi/HxdM7D8rnpw/mqdefault.jpg'
  );
  console.log('resolveThumbnailUrl handles API thumbnails, local thumbnail objects and fallback');
}

{
  const video = { title: 'Foo BAR', tags: ['MyTag'] };
  const byTitle = {
    noShorts: false,
    noBroadcasts: false,
    title: ['foo bar'],
    tags: [],
    duration: [],
  };
  const byTag = {
    noShorts: false,
    noBroadcasts: false,
    title: [],
    tags: ['mytag'],
    duration: [],
  };
  assert.strictEqual(await applyFilters(video, byTitle), 'title');
  assert.strictEqual(await applyFilters(video, byTag), 'tag');
  const byCase = {
    noShorts: false,
    noBroadcasts: false,
    title: ['FOO BAR'].map((t) => t.toLowerCase()),
    tags: ['MYTAG'].map((t) => t.toLowerCase()),
    duration: [],
  };
  assert.strictEqual(await applyFilters(video, byCase), 'title');
  console.log('applyFilters is case-insensitive');
}

{
  const video = { title: '#HashTag video', tags: [] };
  const rules = {
    noShorts: false,
    noBroadcasts: false,
    title: [],
    tags: ['hashtag'],
    duration: [],
  };
  assert.strictEqual(await applyFilters(video, rules), 'tag');
  console.log('applyFilters detects hashtags in title');
}

{
  const video = { title: 'Video', tags: ['popular politics'] };
  const withSpace = {
    noShorts: false,
    noBroadcasts: false,
    title: [],
    tags: ['popular politics'].map((t) => t.toLowerCase().replace(/\s+/g, '')),
    duration: [],
  };
  const noSpace = {
    noShorts: false,
    noBroadcasts: false,
    title: [],
    tags: ['popularpolitics'].map((t) => t.toLowerCase().replace(/\s+/g, '')),
    duration: [],
  };
  assert.strictEqual(await applyFilters(video, withSpace), 'tag');
  assert.strictEqual(await applyFilters(video, noSpace), 'tag');
  console.log('applyFilters matches tags ignoring spaces');
}

{
  const calls2 = [];
  __setCallApi(async (path, params) => {
    calls2.push(path);
    if (path === 'playlistItems') {
      return { items: params.videoId === 'AAA' ? [{}] : [] };
    }
    if (path === 'playlists') {
      return { items: [{ id: 'PL1', snippet: { title: 'List' } }] };
    }
    return { items: [] };
  });
  const ok = await isVideoInPlaylist('AAA', 'PL1');
  assert.strictEqual(ok, true);
  const no = await isVideoInPlaylist('BBB', 'PL1');
  assert.strictEqual(no, false);
  const pls = await listChannelPlaylists('CID');
  assert.deepStrictEqual(pls, [{ id: 'PL1', title: 'List' }]);
  console.log('playlist helpers work');
}

{
  await saveFilters({
    global: { noShorts: false, title: ['foo'] },
    channels: {},
  });
  const reason = await getVideoFilterReason({
    id: '1',
    title: 'foo bar',
    duration: 'PT1M',
  });
  assert.strictEqual(reason, 'title');
  console.log('getVideoFilterReason uses saved filters');
}

{
  await saveFilters({
    global: { noShorts: false },
    channels: {},
  });
  const reason = await getVideoFilterReason({ id: '1', title: 'foo bar' });
  assert.strictEqual(reason, 'missingDuration');
  console.log('getVideoFilterReason skips videos without duration');
}

await import('./storeActions.test.js');
await import('./queueIntegrity.test.js');
await import('./channelCache.test.js');
await import('./autoCollect.test.js');
await import('./syncState.test.js');
await import('./syncMerge.test.js');
await import('./driveSync.test.js');
await import('./deviceSync.test.js');
await import('./syncStorage.test.js');
await import('./settingsSync.test.js');
// Isolate authentication globals and cached tokens from the other sync tests.
const { execFileSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');
execFileSync(process.execPath, [fileURLToPath(new URL('./driveClient.test.js', import.meta.url))], {
  stdio: 'inherit',
});

await import('./playbackRecovery.test.js');
await import('./popupSync.test.js');
