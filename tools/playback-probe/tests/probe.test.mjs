import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import {
  validateUrl,
  attributeSuccess,
  platformOfUrl,
  createScriptSession,
  runScriptMode,
  runProviderMode,
  summarizeResults,
  defaultOutPath,
  getRepoRoot,
  endpointOf,
} from '../lib.mjs';

async function startServer() {
  const requests = [];
  const audio = Buffer.alloc(2048, 0x49);
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/audio.mp3') {
      res.writeHead(206, {
        'content-type': 'audio/mpeg',
        'content-range': 'bytes 0-2047/24000000',
        'content-length': String(audio.length),
      });
      res.end(audio);
      return;
    }
    if (pathname === '/short.mp3') {
      res.writeHead(206, {
        'content-type': 'audio/mpeg',
        'content-range': 'bytes 0-2047/100000',
        'content-length': String(audio.length),
      });
      res.end(audio);
      return;
    }
    if (pathname === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html>oops</html>');
      return;
    }
    if (pathname === '/dead') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    if (pathname === '/redirect') {
      res.writeHead(302, { location: '/audio.mp3' });
      res.end();
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

function oldWyInfo(overrides = {}) {
  return Object.assign({
    name: '测试歌曲', singer: '测试歌手', source: 'wy', songmid: '123456', interval: '04:06',
    albumName: '专辑', albumId: 1, typeUrl: {}, types: [{ type: '320k' }, { type: 'flac' }], _types: {},
  }, overrides);
}

test('validateUrl: Range 短请求校验可播/短片段/HTML/死链/重定向', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const info = oldWyInfo();

  const before = server.requests.length;
  const ok = await validateUrl(server.baseUrl + '/audio.mp3', info, '320k');
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 206);
  assert.equal(ok.bytesRead, 2048);
  assert.equal(ok.totalBytes, 24000000);
  assert.ok(ok.bitrateKbps > 400);
  const rangeReq = server.requests.slice(before).find((r) => r.url === '/audio.mp3');
  assert.match(rangeReq.headers.range || '', /^bytes=0-2047$/);

  const short = await validateUrl(server.baseUrl + '/short.mp3', info, '320k');
  assert.equal(short.ok, false);
  assert.match(short.error, /bitrate-too-low/);

  const html = await validateUrl(server.baseUrl + '/html', info, '320k');
  assert.equal(html.ok, false);
  assert.match(html.error, /bad-response/);

  const dead = await validateUrl(server.baseUrl + '/dead', info, '320k');
  assert.equal(dead.ok, false);

  const redirect = await validateUrl(server.baseUrl + '/redirect', info, '320k');
  assert.equal(redirect.ok, true);
  assert.match(redirect.finalUrl, /\/audio\.mp3$/);
});

test('attributeSuccess: 响应体转义匹配、HEAD 排除、redirection 与末位回退', () => {
  const finalUrl = 'http://cdn.test/a.mp3?x=1&y=2';
  const bodyExact = attributeSuccess(finalUrl, [
    {
      id: 0, method: 'GET', ok: true, status: 200, ms: 15, host: 'api.test',
      url: 'https://api.test/song?id=1', endpoint: endpointOf('https://api.test/song?id=1'),
      bodyText: '{"data":{"url":"http:\\/\\/cdn.test\\/a.mp3?x=1\\u0026y=2"}}', location: '',
    },
  ]);
  assert.equal(bodyExact.matchedBy, 'body-exact');
  assert.equal(bodyExact.endpoint, 'api.test/song');

  const headOnly = attributeSuccess(finalUrl, [
    {
      id: 0, method: 'HEAD', ok: true, status: 200, ms: 5, host: 'cdn.test',
      url: finalUrl, endpoint: endpointOf(finalUrl), bodyText: '', location: '',
    },
  ]);
  assert.equal(headOnly, null);

  const locationExact = attributeSuccess(finalUrl, [
    {
      id: 1, method: 'GET', ok: true, status: 302, ms: 10, host: 'api.test',
      url: 'https://api.test/go', endpoint: 'api.test/go', bodyText: '', location: finalUrl,
    },
  ]);
  assert.equal(locationExact.matchedBy, 'location-exact');

  const noiseOnly = attributeSuccess(finalUrl, [
    {
      id: 2, method: 'GET', ok: true, status: 200, ms: 8, host: 'api.test',
      url: 'https://api.test/version.php', endpoint: 'api.test/version.php', bodyText: '{}', location: '',
    },
  ]);
  assert.equal(noiseOnly, null);

  const lastOk = attributeSuccess(finalUrl, [
    {
      id: 3, method: 'GET', ok: true, status: 200, ms: 12, host: 'api.test',
      url: 'https://api.test/resolve?id=1', endpoint: 'api.test/resolve', bodyText: '{}', location: '',
    },
  ]);
  assert.equal(lastOk.matchedBy, 'last-ok');
});

test('platformOfUrl: 识别各平台域名', () => {
  assert.equal(platformOfUrl('http://m8.music.126.net/a.mp3'), 'wy');
  assert.equal(platformOfUrl('https://ws.stream.qqmusic.qq.com/a.mp3'), 'tx');
  assert.equal(platformOfUrl('http://car-er.kuwo.cn/a.mp3'), 'kw');
  assert.equal(platformOfUrl('http://fsandroid.tx.kugou.com/a.mp3'), 'kg');
  assert.equal(platformOfUrl('http://freetyst.nf.migu.cn/a.mp3'), 'mg');
  assert.equal(platformOfUrl('http://unknown.example/a.mp3'), '');
});

test('createScriptSession: 宿主契约、utils、不跟随 3xx、拒绝隔离', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const script = `
    const { EVENT_NAMES, request, on, send, utils, currentScriptInfo } = globalThis.lx;
    on(EVENT_NAMES.request, async ({ action, source, info }) => {
      if (action !== 'musicUrl') throw new Error('unsupported');
      if (!currentScriptInfo.rawScript.includes('EVENT_NAMES')) throw new Error('rawScript missing');
      if (utils.crypto.md5('abc') !== '900150983cd24fb0d6963f7d28e17f72') throw new Error('md5 bad');
      const def = await utils.zlib.deflate(utils.buffer.from('abc', 'utf-8'));
      const inf = await utils.zlib.inflate(def);
      if (utils.buffer.bufToString(inf, 'utf-8') !== 'abc') throw new Error('zlib bad');
      const resp = await new Promise((resolve, reject) => {
        request(${JSON.stringify(server.baseUrl + '/redirect')}, { method: 'GET' }, (err, r) => err ? reject(err) : resolve(r));
      });
      if (resp.statusCode !== 302) throw new Error('should not follow redirect: ' + resp.statusCode);
      return ${JSON.stringify(server.baseUrl + '/audio.mp3')};
    });
    send(EVENT_NAMES.inited, { status: true, sources: { wy: { name: '网易云音乐', type: 'music', actions: ['musicUrl'], qualitys: ['320k'] } } });
  `;
  const session = createScriptSession({ script, meta: { name: '测试脚本' } });
  assert.equal(await session.init(1000), true);
  assert.ok(session.state.inited.sources.wy);
  const r = await session.resolve('wy', '320k', oldWyInfo(), 2000);
  assert.equal(r.error, null);
  assert.match(r.url, /\/audio\.mp3$/);
  assert.ok(r.requests.some((q) => q.url.endsWith('/redirect') && q.status === 302));

  const silent = createScriptSession({ script: 'const x = 1;' });
  assert.equal(await silent.init(50), false);
});

test('createScriptSession: 未捕获拒绝在子进程中被隔离且不影响后续解析', async () => {
  const { spawnSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const libUrl = pathToFileURL(new URL('../lib.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href;
  const code = `
    import { createScriptSession } from ${JSON.stringify(libUrl)};
    const s = createScriptSession({
      script: "Promise.reject(new Error('boom')); const { EVENT_NAMES, on, send } = globalThis.lx; on(EVENT_NAMES.request, async () => 'http://example.com/a.mp3'); send(EVENT_NAMES.inited, { status: true, sources: { wy: {} } });"
    });
    const inited = await s.init(300);
    const r = await s.resolve('wy', '320k', { name: 'x', singer: 'y', source: 'wy', songmid: '1' }, 500);
    if (inited && r.url === 'http://example.com/a.mp3') console.log('OK');
    process.exit(0);
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /OK/);
});

test('runScriptMode / runProviderMode: 本地 mock 端到端与 Provider 榜汇总', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const songs = { wy: [oldWyInfo()] };
  const script = `
    const { EVENT_NAMES, on, send } = globalThis.lx;
    on(EVENT_NAMES.request, async () => ${JSON.stringify(server.baseUrl + '/audio.mp3')});
    send(EVENT_NAMES.inited, { status: true, sources: { wy: {} } });
  `;
  const scriptResults = await runScriptMode({
    scripts: [{ name: 'mock-source', script }],
    songs,
    platforms: ['wy'],
    quality: '320k',
    rounds: 1,
    timeoutMs: 1500,
  });
  const report = summarizeResults(scriptResults, { mode: 'script', quality: '320k', rounds: 1, platforms: ['wy'], startedAt: '', finishedAt: '', songs: {} });
  assert.equal(report.summary.sources['mock-source'].overall.ok, 1);
  assert.equal(report.summary.sources['mock-source'].overall.total, 1);
  assert.equal(scriptResults[0].validation.ok, true);

  const fakeProvider = {
    id: 'fake-provider',
    upstream: 'fake',
    platforms: {
      wy: {
        qualities: ['320k'],
        resolve: async () => server.baseUrl + '/audio.mp3',
      },
    },
  };
  const providerResults = await runProviderMode({
    providers: [fakeProvider],
    songs,
    platforms: ['wy'],
    quality: '320k',
    rounds: 1,
    timeoutMs: 1500,
  });
  const providerReport = summarizeResults(providerResults, { mode: 'provider', quality: '320k', rounds: 1, platforms: ['wy'], startedAt: '', finishedAt: '', songs: {} });
  assert.equal(providerReport.summary.providers.wy[0].id, 'fake-provider');
  assert.equal(providerReport.summary.providers.wy[0].valid, 1);
  assert.equal(providerReport.summary.providers.wy[0].attempts, 1);
});

test('summarizeResults: 跨平台兜底单列且不计入主榜', () => {
  const results = [
    {
      mode: 'script', round: 1, source: '跨平台源', platform: 'wy', quality: '320k',
      songId: '1', songName: '歌', resolveMs: 10, url: 'http://car-er.kuwo.cn/a.mp3',
      error: null,
      validation: { ok: true, finalUrl: 'http://car-er.kuwo.cn/a.mp3', urlPlatform: 'kw' },
      attribution: { endpoint: 'oiapi.net/api/Kuwo', matchedBy: 'body-exact', ms: 8 },
      crossPlatform: true, requests: [],
    },
  ];
  const report = summarizeResults(results, { mode: 'script', quality: '320k', rounds: 1, platforms: ['wy'], startedAt: '', finishedAt: '', songs: {} });
  assert.equal(report.summary.sources['跨平台源'].overall.ok, 1);
  assert.equal(report.summary.sources['跨平台源'].overall.cross, 1);
  assert.deepEqual(report.summary.providers.wy, []);
  assert.equal(report.summary.crossPlatform.wy[0].id, 'oiapi.net/api/Kuwo');
  assert.equal(report.summary.crossPlatform.wy[0].count, 1);
});

test('defaultOutPath 默认落到系统临时目录而非仓库', () => {
  const out = defaultOutPath('320k', 'provider');
  assert.ok(out.includes('lx-playback-probe-provider-320k-'));
  assert.ok(!out.startsWith(getRepoRoot() + '\\') && !out.startsWith(getRepoRoot() + '/'));
});
