'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startTestServer, createMockLx, oldMusicInfo } = require('./helpers');

test('entry: 初始化声明、拒绝非 musicUrl、旧版 musicInfo 经故障转移出链', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const mock = createMockLx((url) => {
    if (url.startsWith(server.baseUrl)) return undefined;
    if (url.includes('/eapi/song/enhance/player/url/v1')) return { statusCode: 503, body: 'down' };
    if (url.includes('yy.kxwa.top') || url.includes('yy.zddyr.top')) return { statusCode: 503, body: 'down' };
    if (url.includes('metings.qjqq.cn/Song_V1')) {
      return { statusCode: 200, body: { code: 200, data: { url: server.baseUrl + '/ok.mp3' } } };
    }
    throw new Error('unexpected external url: ' + url);
  });
  globalThis.lx = mock.lx;
  const entryPath = path.join(__dirname, '..', 'src', 'entry.js');
  delete require.cache[require.resolve(entryPath)];
  require(entryPath);

  assert.ok(mock.events.inited, 'should send inited');
  assert.equal(mock.events.inited.status, true);
  const sources = mock.events.inited.sources;
  assert.deepEqual(Object.keys(sources), ['wy', 'tx', 'kw', 'kg', 'mg']);
  for (const platform of Object.keys(sources)) {
    assert.deepEqual(sources[platform].qualitys, platform === 'mg' ? ['128k', '320k'] : ['128k', '320k', 'flac']);
    assert.deepEqual(sources[platform].actions, ['musicUrl']);
    assert.equal(sources[platform].type, 'music');
  }
  assert.equal(typeof mock.events.requestHandler, 'function');

  await assert.rejects(
    mock.events.requestHandler({ action: 'search', source: 'wy', info: { musicInfo: {} } }),
    /仅支持歌曲播放取链/
  );

  const url = await mock.events.requestHandler({
    action: 'musicUrl',
    source: 'wy',
    info: { type: '320k', musicInfo: oldMusicInfo('wy') }
  });
  assert.match(url, /\/ok\.mp3$/);
  assert.ok(server.requests.some((r) => r.url === '/ok.mp3' && r.method === 'HEAD'));

  const externalRequests = mock.requests
    .map((r) => r.url)
    .filter((u) => !u.startsWith(server.baseUrl));
  assert.ok(externalRequests.every((u) => /music\.163\.com|kxwa\.top|zddyr\.top|qjqq\.cn/.test(u)), externalRequests.join(','));
  delete globalThis.lx;
});
