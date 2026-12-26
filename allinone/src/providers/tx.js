'use strict';

var constants = require('../constants');
var util = require('../util');

var CYAPI_KEY = '1ffdf5733f5d538760e63d7e46ba17438d9f7b9dfc18c51be1109386fd74c3a1';
var YUAFENG_KEY = '3ff23523e47465224a3f48579acf41f241540ce04b6cc0b94164f37a5b6299d5';
var YUAFENG_LEVELS = {
  '128k': '标准',
  '320k': 'HQ',
  flac: 'SQ'
};
var VKEYS_LEVELS = {
  '128k': 6,
  '320k': 8,
  flac: 10
};

async function resolveCyapi(ctx, input) {
  var mid = input.ids.songmid || input.ids.strMediaMid;
  if (!mid) throw util.makeError('缺少 QQ 歌曲 mid', 'business');
  var url = 'https://cyapi.top/API/qq_music.php?apikey=' + CYAPI_KEY +
    '&type=json&mid=' + encodeURIComponent(mid);
  var resp = await ctx.request(url, {
    method: 'GET',
    headers: {
      'User-Agent': constants.USER_AGENT,
      Accept: 'application/json'
    },
    timeout: 4500
  });
  var body = util.parseJsonBody(resp, 'cyapi 接口');
  var resultUrl = util.pickUrl(body, [['url'], ['data', 'url'], ['data', 'music']]);
  if (!resultUrl) throw util.makeError('cyapi 接口无可用链接', 'business');
  return util.ensureHttpUrl(resultUrl, 'cyapi 接口');
}

async function resolveYuafeng(ctx, input) {
  var mid = input.ids.songmid || input.ids.strMediaMid;
  if (!mid) throw util.makeError('缺少 QQ 歌曲 mid', 'business');
  var level = YUAFENG_LEVELS[input.quality];
  if (!level) throw util.makeError('yuafeng 接口不支持请求音质', 'business');
  var url = 'https://api-v2.yuafeng.cn/API/qqmusic.php?type=' + encodeURIComponent(level) +
    '&mid=' + encodeURIComponent(mid) + '&apikey=' + YUAFENG_KEY;
  var resp = await ctx.request(url, {
    method: 'GET',
    headers: {
      'User-Agent': constants.USER_AGENT,
      Accept: 'application/json'
    },
    timeout: 4500
  });
  var body = util.parseJsonBody(resp, 'yuafeng 接口');
  var resultUrl = util.pickUrl(body, [['data', 'music'], ['music'], ['url'], ['data', 'url']]);
  if (!resultUrl) throw util.makeError('yuafeng 接口无可用链接', 'business');
  return util.ensureHttpUrl(resultUrl, 'yuafeng 接口');
}

async function resolveVkeys(ctx, input) {
  var mid = input.ids.songmid || input.ids.strMediaMid || input.ids.songId;
  if (!mid) throw util.makeError('缺少 QQ 歌曲 mid', 'business');
  var quality = VKEYS_LEVELS[input.quality];
  if (!quality) throw util.makeError('vkeys 接口不支持请求音质', 'business');
  var urls = [
    'https://api.vkeys.cn/v2/music/tencent/geturl?mid=' + encodeURIComponent(mid) + '&quality=' + quality,
    'https://api.vkeys.cn/music/tencent/song/link?mid=' + encodeURIComponent(mid) + '&quality=' + quality
  ];
  var lastError = null;
  for (var i = 0; i < urls.length; i++) {
    try {
      var resp = await ctx.request(urls[i], {
        method: 'GET',
        headers: {
          'User-Agent': constants.USER_AGENT,
          Accept: 'application/json'
        },
        timeout: 4500
      });
      var body = util.parseJsonBody(resp, 'vkeys 接口');
      var data = body.data;
      var resultUrl = '';
      if (data && typeof data === 'object' && typeof data.url === 'string') resultUrl = data.url;
      else if (typeof data === 'string' && /^https?:\/\//i.test(data.trim())) resultUrl = data.trim();
      else if (typeof body.url === 'string') resultUrl = body.url;
      if (resultUrl) return util.ensureHttpUrl(resultUrl, 'vkeys 接口');
      lastError = util.makeError('vkeys 接口无可用链接', 'business');
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || util.makeError('vkeys 接口解析失败', 'network');
}

var providers = [
  {
    id: 'qq-cyapi',
    upstream: 'cyapi',
    requiresCredential: true,
    secrets: [CYAPI_KEY],
    platforms: {
      tx: {
        qualities: ['128k', '320k'],
        priority: 2,
        timeoutMs: 4500,
        resolve: resolveCyapi
      }
    }
  },
  {
    id: 'qq-yuafeng',
    upstream: 'yuafeng',
    requiresCredential: true,
    secrets: [YUAFENG_KEY],
    platforms: {
      tx: {
        qualities: ['128k', '320k', 'flac'],
        priority: 3,
        timeoutMs: 4500,
        resolve: resolveYuafeng
      }
    }
  },
  {
    id: 'qq-vkeys',
    upstream: 'vkeys',
    requiresCredential: false,
    secrets: [],
    platforms: {
      tx: {
        qualities: ['128k', '320k', 'flac'],
        priority: 1,
        timeoutMs: 5000,
        resolve: resolveVkeys
      }
    }
  }
];

module.exports = {
  providers: providers,
  resolveCyapi: resolveCyapi,
  resolveYuafeng: resolveYuafeng,
  resolveVkeys: resolveVkeys,
  CYAPI_KEY: CYAPI_KEY,
  YUAFENG_KEY: YUAFENG_KEY
};
