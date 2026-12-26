'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMockUtils, oldMusicInfo } = require('./helpers');
const util = require('../src/util');
const registry = require('../src/providers/index');
const wy = require('../src/providers/wy');
const kuwo = require('../src/providers/kuwo');
const tx = require('../src/providers/tx');
const hyw = require('../src/providers/hyw');

function makeInput(platform, quality) {
  const musicInfo = oldMusicInfo(platform);
  const ids = util.normalizeMusicInfo(platform, musicInfo);
  return {
    source: platform,
    quality: quality || '320k',
    ids,
    name: musicInfo.name,
    singer: musicInfo.singer,
    interval: musicInfo.interval,
    albumName: musicInfo.albumName,
    musicInfo
  };
}

function makeCtx(handler) {
  const calls = [];
  const ctx = {
    utils: createMockUtils(),
    request: async function (url, options) {
      calls.push({ url: url, options: options || {} });
      if (typeof handler === 'function') {
        const res = await handler(url, options || {}, calls.length);
        if (res instanceof Error) throw res;
        return res;
      }
      return handler;
    }
  };
  return { ctx, calls };
}

function getProvider(id) {
  const found = registry.providers.find((p) => p.id === id);
  assert.ok(found, 'missing provider ' + id);
  return found;
}

test('normalizeMusicInfo: 五平台旧版扁平字段', () => {
  const wyInfo = util.normalizeMusicInfo('wy', oldMusicInfo('wy'));
  assert.equal(wyInfo.songmid, '1426233208');
  const txInfo = util.normalizeMusicInfo('tx', oldMusicInfo('tx'));
  assert.equal(txInfo.songmid, '001XD6Lp4RjKKq');
  assert.equal(txInfo.strMediaMid, '0010nqwg1G03xP');
  assert.equal(txInfo.songId, '102376326');
  const kwInfo = util.normalizeMusicInfo('kw', oldMusicInfo('kw'));
  assert.equal(kwInfo.rid, '80081791');
  const kgInfo = util.normalizeMusicInfo('kg', oldMusicInfo('kg'));
  assert.equal(kgInfo.hash, '337D5E77AA94AEFC88BD1D67544FA0B9');
  assert.equal(kgInfo.qualityHashes.flac, 'E71E89437A320694A48D8F9C5D6F8577');
  const mgInfo = util.normalizeMusicInfo('mg', oldMusicInfo('mg'));
  assert.equal(mgInfo.copyrightId, '60084600081');
});

test('registry: inited 仅声明五平台与支持音质，且优先级符合预期', () => {
  const sources = registry.getDeclaredSources();
  assert.deepEqual(Object.keys(sources), ['wy', 'tx', 'kw', 'kg', 'mg']);
  for (const platform of Object.keys(sources)) {
    assert.equal(sources[platform].type, 'music');
    assert.deepEqual(sources[platform].actions, ['musicUrl']);
    assert.deepEqual(sources[platform].qualitys, platform === 'mg' ? ['128k', '320k'] : ['128k', '320k', 'flac']);
  }
  assert.ok(!sources.qs && !sources.xm && !sources.ytb);
  const ids = registry.providers.map((p) => p.id);
  assert.ok(ids.includes('xinghai-api'));
  assert.equal(ids.filter((id) => id === 'xinghai-api').length, 1);
  for (const id of ['wy-official-eapi', 'wy-qjqq', 'kuwo-mobile', 'oiapi-kuwo', 'qq-cyapi', 'qq-yuafeng', 'qq-vkeys', 'hyw-node']) {
    assert.ok(ids.includes(id), 'missing ' + id);
  }
  const xinghai = getProvider('xinghai-api');
  assert.deepEqual(Object.keys(xinghai.platforms).sort(), ['kg', 'kw', 'mg', 'wy']);
  assert.ok(getProvider('kuwo-mobile').platforms.kw.priority < xinghai.platforms.kw.priority);
  assert.ok(xinghai.platforms.kw.priority < getProvider('oiapi-kuwo').platforms.kw.priority);
  assert.ok(xinghai.platforms.kg.priority < getProvider('hyw-node').platforms.kg.priority);
  assert.ok(getProvider('qq-vkeys').platforms.tx.priority < getProvider('qq-cyapi').platforms.tx.priority);
  assert.ok(getProvider('qq-cyapi').platforms.tx.priority < getProvider('qq-yuafeng').platforms.tx.priority);
  assert.ok(getProvider('qq-yuafeng').platforms.tx.priority < getProvider('hyw-node').platforms.tx.priority);
  assert.ok(getProvider('wy-official-eapi').platforms.wy.priority < xinghai.platforms.wy.priority);
  assert.ok(xinghai.platforms.wy.priority < getProvider('wy-qjqq').platforms.wy.priority);
});

test('wy-official-eapi: 构造 eapi 表单并解析链接', async () => {
  const provider = getProvider('wy-official-eapi');
  const fake = makeCtx({ statusCode: 200, body: { data: [{ url: 'http://audio.test/wy-eapi.mp3', code: 200 }] } });
  const url = await provider.platforms.wy.resolve(fake.ctx, makeInput('wy', '320k'));
  assert.equal(url, 'http://audio.test/wy-eapi.mp3');
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].url, /interface3\.music\.163\.com\/eapi\/song\/enhance\/player\/url\/v1/);
  assert.equal(fake.calls[0].options.method, 'POST');
  assert.match(fake.calls[0].options.body, /^params=[0-9A-F]+$/);
  assert.match(fake.calls[0].options.headers.Cookie, /os=pc/);
});

test('wy-qjqq: 按音质映射 level 并解析 data.url', async () => {
  const provider = getProvider('wy-qjqq');
  assert.deepEqual(provider.platforms.wy.qualities, ['128k', '320k']);
  assert.deepEqual(getProvider('wy-official-eapi').platforms.wy.qualities, ['128k', '320k']);
  const levels = { '128k': 'standard', '320k': 'exhigh' };
  for (const q of Object.keys(levels)) {
    const fake = makeCtx({ statusCode: 200, body: { code: 200, data: { url: 'http://audio.test/q-' + q + '.mp3' } } });
    const url = await provider.platforms.wy.resolve(fake.ctx, makeInput('wy', q));
    assert.equal(url, 'http://audio.test/q-' + q + '.mp3');
    assert.match(fake.calls[0].url, /metings\.qjqq\.cn\/Song_V1/);
    assert.equal(fake.calls[0].options.form.level, levels[q]);
    assert.equal(fake.calls[0].options.form.url, '1426233208');
  }
});

test('xinghai-api: 四平台参数构造、双域名回退与令牌刷新', async () => {
  const provider = getProvider('xinghai-api');
  const expectations = {
    wy: { source: 'netease', songmid: '1426233208' },
    kw: { source: 'kw', name: '阿司匹林' },
    kg: { source: 'kg', mainHash: '337D5E77AA94AEFC88BD1D67544FA0B9' },
    mg: { source: 'migu', songmid: '3799664' }
  };
  for (const platform of Object.keys(expectations)) {
    const returnedUrl = platform === 'mg'
      ? 'https://freetyst.nf.migu.cn/public/test/MP3_128_16_Stero/60084600081.mp3?Key=abc'
      : 'http://audio.test/xh-' + platform + '.mp3';
    const fake = makeCtx({ statusCode: 200, body: { code: 200, url: returnedUrl } });
    const quality = platform === 'kg' ? 'flac' : '320k';
    const url = await provider.platforms[platform].resolve(fake.ctx, makeInput(platform, quality));
    if (platform === 'mg') assert.equal(url, returnedUrl.replace('MP3_128_16', 'MP3_320_16'));
    else assert.equal(url, returnedUrl);
    assert.equal(fake.calls.length, 1);
    const parsed = new URL(fake.calls[0].url);
    assert.equal(parsed.host, 'yy.kxwa.top');
    assert.equal(parsed.pathname, '/lx/api/');
    for (const key of Object.keys(expectations[platform])) {
      assert.equal(parsed.searchParams.get(key), expectations[platform][key], platform + '.' + key);
    }
    if (platform === 'kg') {
      assert.equal(parsed.searchParams.get('hash'), 'E71E89437A320694A48D8F9C5D6F8577');
    }
  }

  const mgLowFake = makeCtx({ statusCode: 200, body: { code: 200, url: 'https://freetyst.nf.migu.cn/public/test/MP3_128_16_Stero/60084600081.mp3' } });
  const mgLow = await provider.platforms.mg.resolve(mgLowFake.ctx, makeInput('mg', '128k'));
  assert.equal(mgLow, 'https://freetyst.nf.migu.cn/public/test/MP3_128_16_Stero/60084600081.mp3');

  const fallbackFake = makeCtx((url, opts, count) => {
    if (count === 1) return new Error('network down');
    return { statusCode: 200, body: { code: 200, url: 'http://audio.test/xh-backup.mp3' } };
  });
  const fallbackUrl = await provider.platforms.wy.resolve(fallbackFake.ctx, makeInput('wy', '320k'));
  assert.equal(fallbackUrl, 'http://audio.test/xh-backup.mp3');
  assert.equal(fallbackFake.calls.length, 2);
  assert.equal(new URL(fallbackFake.calls[1].url).host, 'yy.zddyr.top');

  const tokenFake = makeCtx((url, opts, count) => {
    if (url.indexOf('token.php') >= 0) {
      return { statusCode: 200, body: { code: 0, data: { token: 'xh3.test-token', expires_in: 300 } } };
    }
    if (!opts.headers || !opts.headers['X-Token']) {
      return { statusCode: 200, body: { code: 401, msg: 'need token' } };
    }
    assert.equal(opts.headers['X-Token'], 'xh3.test-token');
    return { statusCode: 200, body: { code: 200, url: 'http://audio.test/xh-token.mp3' } };
  });
  const tokenUrl = await provider.platforms.wy.resolve(tokenFake.ctx, makeInput('wy', '320k'));
  assert.equal(tokenUrl, 'http://audio.test/xh-token.mp3');
  assert.ok(tokenFake.calls.some((c) => c.url.indexOf('token.php?device_id=') >= 0));
  assert.ok(tokenFake.calls.some((c) => c.options.headers && c.options.headers['X-Token'] === 'xh3.test-token'));
});

test('kuwo-mobile: 128k/320k 映射且不声明 flac；域名回退', async () => {
  const provider = getProvider('kuwo-mobile');
  assert.deepEqual(provider.platforms.kw.qualities, ['128k', '320k']);
  const fake = makeCtx({ statusCode: 200, body: { code: 200, data: { url: 'http://audio.test/kw.mp3' } } });
  const url = await provider.platforms.kw.resolve(fake.ctx, makeInput('kw', '320k'));
  assert.equal(url, 'http://audio.test/kw.mp3');
  const parsed = new URL(fake.calls[0].url);
  assert.equal(parsed.searchParams.get('rid'), '80081791');
  assert.equal(parsed.searchParams.get('br'), '320kmp3');

  const lowFake = makeCtx({ statusCode: 200, body: { code: 200, data: { url: 'http://audio.test/kw-128.mp3' } } });
  await provider.platforms.kw.resolve(lowFake.ctx, makeInput('kw', '128k'));
  assert.equal(new URL(lowFake.calls[0].url).searchParams.get('br'), '128kmp3');

  await assert.rejects(
    () => provider.platforms.kw.resolve(makeCtx({}).ctx, makeInput('kw', 'flac')),
    (err) => err.kind === 'business'
  );

  const fallbackFake = makeCtx((url, opts, count) => {
    if (count === 1) return new Error('network');
    return { statusCode: 200, body: { code: 200, url: 'http://audio.test/kw-backup.mp3' } };
  });
  const backupUrl = await provider.platforms.kw.resolve(fallbackFake.ctx, makeInput('kw', '320k'));
  assert.equal(backupUrl, 'http://audio.test/kw-backup.mp3');
  assert.equal(new URL(fallbackFake.calls[1].url).host, 'mobi.kuwo.cn');
});

test('oiapi-kuwo: br 映射与曲目匹配校验', async () => {
  const provider = getProvider('oiapi-kuwo');
  const fake = makeCtx({
    statusCode: 200,
    body: { code: 200, data: { url: 'http://audio.test/oiapi-kw.mp3', song: '阿司匹林', singer: '王以太' } }
  });
  const url = await provider.platforms.kw.resolve(fake.ctx, makeInput('kw', 'flac'));
  assert.equal(url, 'http://audio.test/oiapi-kw.mp3');
  const parsed = new URL(fake.calls[0].url);
  assert.equal(parsed.host, 'oiapi.net');
  assert.equal(parsed.searchParams.get('br'), '1');
  assert.equal(parsed.searchParams.get('n'), '1');

  const mismatchFake = makeCtx({
    statusCode: 200,
    body: { code: 200, data: { url: 'http://audio.test/other.mp3', song: '完全不同', singer: '别人' } }
  });
  await assert.rejects(
    () => provider.platforms.kw.resolve(mismatchFake.ctx, makeInput('kw', '320k')),
    /不匹配/
  );
});

test('tx providers: cyapi、yuafeng、vkeys 请求格式与解析', async () => {
  const cy = getProvider('qq-cyapi');
  const cyFake = makeCtx({ statusCode: 200, body: { url: 'http://audio.test/cy.mp3' } });
  const cyUrl = await cy.platforms.tx.resolve(cyFake.ctx, makeInput('tx', '320k'));
  assert.equal(cyUrl, 'http://audio.test/cy.mp3');
  assert.match(cyFake.calls[0].url, /cyapi\.top\/API\/qq_music\.php/);
  assert.match(cyFake.calls[0].url, /mid=001XD6Lp4RjKKq/);
  assert.ok(cy.secrets.includes(tx.CYAPI_KEY));
  await assert.rejects(
    () => cy.platforms.tx.resolve(makeCtx({ statusCode: 200, body: {} }).ctx, makeInput('tx', '320k')),
    (err) => !String(err.message).includes(tx.CYAPI_KEY)
  );

  const yu = getProvider('qq-yuafeng');
  const yuFake = makeCtx({ statusCode: 200, body: { data: { music: 'http://audio.test/yu.mp3' } } });
  const yuUrl = await yu.platforms.tx.resolve(yuFake.ctx, makeInput('tx', 'flac'));
  assert.equal(yuUrl, 'http://audio.test/yu.mp3');
  assert.equal(new URL(yuFake.calls[0].url).searchParams.get('type'), 'SQ');
  assert.ok(yu.secrets.includes(tx.YUAFENG_KEY));
  await assert.rejects(
    () => yu.platforms.tx.resolve(makeCtx({ statusCode: 200, body: {} }).ctx, makeInput('tx', '320k')),
    (err) => !String(err.message).includes(tx.YUAFENG_KEY)
  );

  const vk = getProvider('qq-vkeys');
  const vkFake = makeCtx((url, opts, count) => {
    if (count === 1) return { statusCode: 200, body: { code: 400, data: null } };
    return { statusCode: 200, body: { data: { url: 'http://audio.test/vk.mp3' } } };
  });
  const vkUrl = await vk.platforms.tx.resolve(vkFake.ctx, makeInput('tx', '320k'));
  assert.equal(vkUrl, 'http://audio.test/vk.mp3');
  assert.match(vkFake.calls[0].url, /api\.vkeys\.cn\/v2\/music\/tencent\/geturl\?mid=001XD6Lp4RjKKq&quality=8/);
  assert.match(vkFake.calls[1].url, /api\.vkeys\.cn\/music\/tencent\/song\/link\?mid=001XD6Lp4RjKKq&quality=8/);
  const vkFlacFake = makeCtx({ statusCode: 200, body: { data: { url: 'http://audio.test/vk-flac.flac' } } });
  await vk.platforms.tx.resolve(vkFlacFake.ctx, makeInput('tx', 'flac'));
  assert.match(vkFlacFake.calls[0].url, /quality=10/);
});

test('hyw-node: tx/kg 请求格式、凭据不泄露与解析', async () => {
  const provider = getProvider('hyw-node');
  const txFake = makeCtx({ statusCode: 200, body: { url: 'http://audio.test/hyw-tx.mp3' } });
  const txUrl = await provider.platforms.tx.resolve(txFake.ctx, makeInput('tx', '320k'));
  assert.equal(txUrl, 'http://audio.test/hyw-tx.mp3');
  const txParsed = new URL(txFake.calls[0].url);
  assert.equal(txParsed.host, '103.79.184.97');
  assert.equal(txParsed.searchParams.get('source'), 'tx');
  assert.equal(txParsed.searchParams.get('songId'), '001XD6Lp4RjKKq');
  assert.equal(txParsed.searchParams.get('quality'), '320k');
  assert.equal(txParsed.searchParams.get('key'), hyw.CARD_KEY);
  assert.equal(txFake.calls[0].options.headers['X-Card-Key'], hyw.CARD_KEY);
  assert.ok(provider.secrets.includes(hyw.CARD_KEY));

  const kgFake = makeCtx({ statusCode: 200, body: { data: { url: 'http://audio.test/hyw-kg.mp3' } } });
  const kgUrl = await provider.platforms.kg.resolve(kgFake.ctx, makeInput('kg', 'flac'));
  assert.equal(kgUrl, 'http://audio.test/hyw-kg.mp3');
  const kgParsed = new URL(kgFake.calls[0].url);
  assert.equal(kgParsed.searchParams.get('source'), 'kg');
  assert.equal(kgParsed.searchParams.get('songId'), '337D5E77AA94AEFC88BD1D67544FA0B9');
  assert.equal(kgParsed.searchParams.get('quality'), 'flac');

  await assert.rejects(
    () => provider.platforms.tx.resolve(makeCtx({ statusCode: 200, body: {} }).ctx, makeInput('tx', '320k')),
    (err) => !String(err.message).includes(hyw.CARD_KEY)
  );
});
