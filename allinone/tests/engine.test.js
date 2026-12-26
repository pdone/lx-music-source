'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, createMockLx, oldMusicInfo } = require('./helpers');
const http = require('../src/http');
const util = require('../src/util');
const validate = require('../src/validate');
const { createScheduler } = require('../src/scheduler');

const FAST_CONFIG = {
  totalTimeoutMs: 2500,
  providerTimeoutMs: 400,
  hedgeDelayMs: 50,
  maxConcurrentProviders: 2,
  cacheTtlMs: 5000,
  cacheRecheckMs: 1000,
  cacheMaxEntries: 10,
  healthFailThreshold: 2,
  cooldownMs: 150,
  validateHeadTimeoutMs: 400,
  validateRangeTimeoutMs: 400
};

function fakeProvider(id, priority, resolve, secrets) {
  return {
    id,
    upstream: id,
    secrets: secrets || [],
    platforms: {
      wy: {
        qualities: ['128k', '320k', 'flac'],
        priority,
        timeoutMs: 400,
        resolve
      }
    }
  };
}

function songWithId(platform, songmid) {
  const info = oldMusicInfo(platform);
  info.songmid = songmid;
  return info;
}

test('validateUrl: 可播音频 HEAD 通过且不触发 Range GET', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const validator = validate.createValidator(lx.request, FAST_CONFIG);
  const before = server.requests.length;
  const result = await validator.validateUrl(server.baseUrl + '/ok.mp3', oldMusicInfo('wy'), '320k');
  assert.equal(result.ok, true);
  assert.equal(result.method, 'HEAD');
  assert.equal(result.totalBytes, 24000000);
  const added = server.requests.slice(before);
  assert.equal(added.length, 1);
  assert.equal(added[0].method, 'HEAD');
});

test('validateUrl: HTML、JSON、短片段、非法格式与超时均拒绝', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const validator = validate.createValidator(lx.request, Object.assign({}, FAST_CONFIG, {
    validateHeadTimeoutMs: 100,
    validateRangeTimeoutMs: 100
  }));
  const info = oldMusicInfo('wy');
  const cases = [
    ['/html', 'media'],
    ['/json', 'media'],
    ['/short.mp3', 'media'],
    ['/slow', 'timeout']
  ];
  for (const [path, expectedKind] of cases) {
    const result = await validator.validateUrl(server.baseUrl + path, info, '320k');
    assert.equal(result.ok, false, path);
    assert.equal(result.kind, expectedKind, path + ' kind=' + result.kind);
  }
  const badFormat = await validator.validateUrl('ftp://example.com/a.mp3', info, '320k');
  assert.equal(badFormat.ok, false);
  const tooLong = await validator.validateUrl('http://example.com/' + 'a'.repeat(2050), info, '320k');
  assert.equal(tooLong.ok, false);
});

test('validateUrl: 3xx 自行跟随、HEAD 405 降级 Range GET 且只取限定范围', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const validator = validate.createValidator(lx.request, FAST_CONFIG);
  const info = oldMusicInfo('wy');
  const redirected = await validator.validateUrl(server.baseUrl + '/redirect', info, '320k');
  assert.equal(redirected.ok, true);
  assert.match(redirected.url, /\/ok\.mp3$/);

  const before = server.requests.length;
  const fallback = await validator.validateUrl(server.baseUrl + '/head405', info, '320k');
  assert.equal(fallback.ok, true);
  assert.equal(fallback.method, 'GET-Range');
  const added = server.requests.slice(before);
  const rangeReq = added.find((r) => r.method === 'GET');
  assert.ok(rangeReq, 'should issue range GET');
  assert.match(rangeReq.headers.range || '', /^bytes=0-2047$/);
});

test('validateUrl: flac 档位低码率会被拒绝', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const validator = validate.createValidator(lx.request, FAST_CONFIG);
  const info = oldMusicInfo('wy');
  const result = await validator.validateUrl(server.baseUrl + '/short.mp3', info, 'flac');
  assert.equal(result.ok, false);
});

test('http.requestFollow: lx.request 不自动跟随 3xx 时由辅助层跟随', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const raw = await http.requestFollow(lx.request, server.baseUrl + '/redirect', { method: 'HEAD', timeout: 1000 }, 3);
  assert.equal(raw.statusCode, 200);
  assert.match(raw.url, /\/ok\.mp3$/);
});

test('scheduler: 首选返回坏链时自动切换下一 Provider', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const calls = [];
  const providers = [
    fakeProvider('p1', 1, async () => { calls.push('p1'); return server.baseUrl + '/html'; }),
    fakeProvider('p2', 2, async () => { calls.push('p2'); return server.baseUrl + '/ok.mp3'; })
  ];
  const scheduler = createScheduler({ providers, lx, config: FAST_CONFIG });
  const url = await scheduler.resolve('wy', '320k', oldMusicInfo('wy'));
  assert.match(url, /\/ok\.mp3$/);
  assert.deepEqual(calls, ['p1', 'p2']);
});

test('scheduler: 全部失败时返回中文错误且不返回伪地址', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const providers = [
    fakeProvider('p1', 1, async () => { throw util.makeError('模拟失败', 'network'); }),
    fakeProvider('p2', 2, async () => server.baseUrl + '/short.mp3')
  ];
  const scheduler = createScheduler({ providers, lx, config: FAST_CONFIG });
  await assert.rejects(
    () => scheduler.resolve('wy', '320k', oldMusicInfo('wy')),
    (err) => /未找到可播放链接/.test(err.message) && /p1/.test(err.message) && /p2/.test(err.message)
  );
});

test('scheduler: 慢 Provider 被对冲跳过且总超时可控', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  const providers = [
    fakeProvider('slow-first', 1, () => new Promise(() => {})),
    fakeProvider('fast-second', 2, async () => server.baseUrl + '/ok.mp3')
  ];
  const scheduler = createScheduler({
    providers,
    lx,
    config: Object.assign({}, FAST_CONFIG, { hedgeDelayMs: 40, providerTimeoutMs: 500, totalTimeoutMs: 1200 })
  });
  const t0 = Date.now();
  const url = await scheduler.resolve('wy', '320k', oldMusicInfo('wy'));
  assert.match(url, /\/ok\.mp3$/);
  assert.ok(Date.now() - t0 < 800);
});

test('scheduler: 总超时触发拒绝', async () => {
  const { lx } = createMockLx();
  const providers = [
    fakeProvider('hang1', 1, () => new Promise(() => {})),
    fakeProvider('hang2', 2, () => new Promise(() => {}))
  ];
  const scheduler = createScheduler({
    providers,
    lx,
    config: Object.assign({}, FAST_CONFIG, { hedgeDelayMs: 20, providerTimeoutMs: 500, totalTimeoutMs: 120 })
  });
  const t0 = Date.now();
  await assert.rejects(
    () => scheduler.resolve('wy', '320k', oldMusicInfo('wy')),
    (err) => /解析超时|未找到可播放链接/.test(err.message)
  );
  assert.ok(Date.now() - t0 < 800);
});

test('scheduler: 连续失败进入冷却并在冷却后恢复', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  let calls = 0;
  const provider = fakeProvider('flaky', 1, async () => {
    calls += 1;
    if (calls <= 2) throw util.makeError('模拟网络失败', 'network');
    return server.baseUrl + '/ok.mp3';
  });
  const scheduler = createScheduler({ providers: [provider], lx, config: FAST_CONFIG });
  await assert.rejects(() => scheduler.resolve('wy', '320k', songWithId('wy', 'song-1')));
  assert.equal(calls, 1);
  await assert.rejects(() => scheduler.resolve('wy', '320k', songWithId('wy', 'song-2')));
  assert.equal(calls, 2);
  await assert.rejects(
    () => scheduler.resolve('wy', '320k', songWithId('wy', 'song-3')),
    (err) => /冷却/.test(err.message)
  );
  assert.equal(calls, 2);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const url = await scheduler.resolve('wy', '320k', songWithId('wy', 'song-3'));
  assert.match(url, /\/ok\.mp3$/);
  assert.equal(calls, 3);
});

test('scheduler: 缓存命中前重新校验、失效后重新解析', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  let calls = 0;
  const provider = fakeProvider('cache-provider', 1, async () => {
    calls += 1;
    return server.baseUrl + '/ok.mp3';
  });
  const scheduler = createScheduler({ providers: [provider], lx, config: FAST_CONFIG });
  const info = oldMusicInfo('wy');
  const first = await scheduler.resolve('wy', '320k', info);
  const second = await scheduler.resolve('wy', '320k', info);
  assert.equal(first, second);
  assert.equal(calls, 1);
  const headCount = server.requests.filter((r) => r.url === '/ok.mp3' && r.method === 'HEAD').length;
  assert.ok(headCount >= 2, '缓存命中前应重新校验');

  server.state.okFails = true;
  await assert.rejects(() => scheduler.resolve('wy', '320k', info));
  assert.equal(calls, 2, '缓存失效后应重新解析');
});

test('scheduler: 同一歌曲并发请求合并为一次解析', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const { lx } = createMockLx();
  let calls = 0;
  const provider = fakeProvider('dedupe-provider', 1, async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return server.baseUrl + '/ok.mp3';
  });
  const scheduler = createScheduler({ providers: [provider], lx, config: FAST_CONFIG });
  const info = oldMusicInfo('wy');
  const [a, b] = await Promise.all([
    scheduler.resolve('wy', '320k', info),
    scheduler.resolve('wy', '320k', info)
  ]);
  assert.equal(a, b);
  assert.equal(calls, 1);
});

test('scheduler: 错误信息脱敏，不泄露密钥与完整签名链接', async () => {
  const { lx } = createMockLx();
  const secret = 'SECRETKEY1234567890ABCDEF';
  const provider = fakeProvider('leak-provider', 1, async () => {
    throw util.makeError('bad https://api.example.com/path?token=' + secret + ' ' + secret, 'network');
  }, [secret]);
  const scheduler = createScheduler({ providers: [provider], lx, config: FAST_CONFIG });
  await assert.rejects(
    () => scheduler.resolve('wy', '320k', oldMusicInfo('wy')),
    (err) => !err.message.includes(secret) && !err.message.includes('token=' + secret) && /leak-provider/.test(err.message)
  );
});

test('scheduler: 不支持的平台与无可用线路拒绝', async () => {
  const { lx } = createMockLx();
  const provider = fakeProvider('only-wy', 1, async () => 'http://127.0.0.1/ok.mp3');
  const scheduler = createScheduler({ providers: [provider], lx, config: FAST_CONFIG });
  await assert.rejects(() => scheduler.resolve('qs', '320k', oldMusicInfo('wy')), /不支持的平台/);
  const kwProvider = {
    id: 'kw-only', upstream: 'kw-only', secrets: [],
    platforms: { kw: { qualities: ['128k'], priority: 1, resolve: async () => 'http://127.0.0.1/ok.mp3' } }
  };
  const scheduler2 = createScheduler({ providers: [kwProvider], lx, config: FAST_CONFIG });
  await assert.rejects(() => scheduler2.resolve('kw', 'flac', oldMusicInfo('kw')), /当前音质没有可用线路/);
});
