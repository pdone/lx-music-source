'use strict';

var constants = require('../constants');
var util = require('../util');

var HOSTS = ['https://yy.kxwa.top/lx/api/', 'https://yy.zddyr.top/lx/api/'];
var deviceId = '';
var tokenCache = {};

function getDeviceId() {
  if (!deviceId) {
    deviceId = 'lx-agg-' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  }
  return deviceId;
}

async function fetchToken(ctx, base) {
  var now = Date.now();
  if (tokenCache[base] && tokenCache[base].expiresAt > now) return tokenCache[base].token;
  if (!ctx.utils || !ctx.utils.buffer) return '';
  var resp = await ctx.request(base + 'token.php?device_id=' + encodeURIComponent(getDeviceId()), {
    method: 'GET',
    headers: {
      'User-Agent': 'lx-music',
      'X-Client': 'LX-Music-Mobile'
    },
    timeout: 3000
  });
  var body = util.parseJsonBody(resp, '星海令牌接口');
  var token = body && body.data && typeof body.data.token === 'string' ? body.data.token : '';
  if (token) {
    var expires = Number(body.data.expires_in) > 0 ? Number(body.data.expires_in) : 240;
    tokenCache[base] = {
      token: token,
      expiresAt: now + Math.max(60, expires - 30) * 1000
    };
  }
  return token;
}

function buildQuery(params) {
  return Object.keys(params).map(function (key) {
    return encodeURIComponent(key) + '=' + encodeURIComponent(params[key] == null ? '' : String(params[key]));
  }).join('&');
}

async function requestHost(ctx, base, params, useToken) {
  var headers = {
    'User-Agent': constants.USER_AGENT,
    Accept: 'application/json'
  };
  if (useToken) {
    var token = await fetchToken(ctx, base);
    if (!token) throw util.makeError('星海接口令牌获取失败', 'limited');
    headers['X-Token'] = token;
    headers['X-Client'] = 'LX-Music-Mobile';
  }
  var resp = await ctx.request(base + '?' + buildQuery(params), {
    method: 'GET',
    headers: headers,
    timeout: 5000
  });
  var body = util.parseJsonBody(resp, '星海接口');
  var code = Number(body.code);
  if (code !== 200) {
    if (code === 401 || code === 403 || body.auth) {
      throw util.makeError('星海接口需要刷新令牌', 'limited');
    }
    throw util.makeError('星海接口无可用链接', 'business');
  }
  var url = body.url || (body.data && body.data.url) || '';
  if (url) return util.ensureHttpUrl(url, '星海接口');
  if (body.auth && (body.auth.tk_mismatch || body.auth.device_id === 'untrusted-token' || body.auth.tk_error)) {
    throw util.makeError('星海接口需要刷新令牌', 'limited');
  }
  throw util.makeError('星海接口未返回播放链接', 'business');
}

function rewriteMiguUrl(rawUrl, quality) {
  if (quality === '128k') return rawUrl;
  if (quality !== '320k') throw util.makeError('咪咕接口不支持请求音质', 'business');
  var rewritten = String(rawUrl).replace('MP3_128_16', 'MP3_320_16');
  if (rewritten === rawUrl) throw util.makeError('咪咕链接未命中音质路径', 'business');
  return rewritten;
}

async function resolveXinghai(ctx, input) {
  var ids = input.ids;
  var platform = input.source;
  var quality = input.quality;
  var params;
  if (platform === 'wy') {
    if (!ids.songmid) throw util.makeError('缺少网易云歌曲 ID', 'business');
    params = { source: 'netease', songmid: ids.songmid, quality: quality };
  } else if (platform === 'kw') {
    if (!(ids.songmid || ids.rid)) throw util.makeError('缺少酷我歌曲 ID', 'business');
    params = {
      source: 'kw',
      name: input.name || '',
      singer: input.singer || '',
      songmid: ids.songmid || ids.rid,
      interval: input.interval || '',
      albumName: input.albumName || '',
      quality: quality
    };
  } else if (platform === 'kg') {
    var hash = ids.hash || ids.songmid;
    if (!hash) throw util.makeError('缺少酷狗歌曲 hash', 'business');
    var qualityHash = (ids.qualityHashes && ids.qualityHashes[quality]) || hash;
    params = {
      source: 'kg',
      quality: quality,
      songmid: ids.songmid || ids.hash,
      albumId: ids.albumId || '',
      mainHash: hash,
      hash: qualityHash
    };
  } else if (platform === 'mg') {
    var rid = ids.songmid || ids.copyrightId;
    if (!rid) throw util.makeError('缺少咪咕歌曲 ID', 'business');
    params = { source: 'migu', songmid: rid, quality: quality };
  } else {
    throw util.makeError('星海接口不支持该平台', 'business');
  }
  function finalize(url) {
    return platform === 'mg' ? rewriteMiguUrl(url, quality) : url;
  }
  var lastError = null;
  for (var i = 0; i < HOSTS.length; i++) {
    var base = HOSTS[i];
    try {
      return finalize(await requestHost(ctx, base, params, false));
    } catch (e1) {
      lastError = e1;
      if (e1 && e1.kind === 'limited') {
        try {
          return finalize(await requestHost(ctx, base, params, true));
        } catch (e2) {
          lastError = e2;
        }
      }
    }
  }
  throw lastError || util.makeError('星海接口解析失败', 'network');
}

var platforms = {};
['wy', 'kw', 'kg', 'mg'].forEach(function (platform) {
  platforms[platform] = {
    qualities: platform === 'mg' ? ['128k', '320k'] : ['128k', '320k', 'flac'],
    priority: platform === 'wy' || platform === 'kw' ? 2 : 1,
    timeoutMs: 5000,
    resolve: resolveXinghai
  };
});

var providers = [
  {
    id: 'xinghai-api',
    upstream: 'xinghai-api',
    requiresCredential: false,
    secrets: [],
    platforms: platforms
  }
];

module.exports = {
  providers: providers,
  resolveXinghai: resolveXinghai
};
