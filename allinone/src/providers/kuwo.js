'use strict';

var constants = require('../constants');
var util = require('../util');

var KUWO_BR = {
  '128k': '128kmp3',
  '320k': '320kmp3'
};

function buildKuwoQuery(rid, br) {
  return 'f=web&user=0&source=kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid=' +
    encodeURIComponent(rid) + '&br=' + encodeURIComponent(br);
}

async function resolveKuwoMobile(ctx, input) {
  var rid = input.ids.rid || input.ids.songmid;
  if (!rid) throw util.makeError('缺少酷我歌曲 ID', 'business');
  var br = KUWO_BR[input.quality];
  if (!br) throw util.makeError('酷我手机直连不支持请求音质', 'business');
  var query = buildKuwoQuery(rid, br);
  var hosts = ['http://nmobi.kuwo.cn/mobi.s?' + query, 'http://mobi.kuwo.cn/mobi.s?' + query];
  var lastError = null;
  for (var i = 0; i < hosts.length; i++) {
    try {
      var resp = await ctx.request(hosts[i], {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36'
        },
        timeout: 3500
      });
      var body = util.parseJsonBody(resp, '酷我手机接口');
      if (body.code != null && Number(body.code) !== 200) {
        throw util.makeError('酷我手机接口无可用链接', 'business');
      }
      var url = util.pickUrl(body, [['data', 'url'], ['url'], ['data', 'surl']]);
      if (url) return util.ensureHttpUrl(url, '酷我手机接口');
      throw util.makeError('酷我手机接口无可用链接', 'business');
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || util.makeError('酷我手机接口解析失败', 'network');
}

async function resolveOiapiKuwo(ctx, input) {
  var keyword = ((input.name || '') + ' ' + (input.singer || '')).replace(/\s+/g, ' ').trim();
  if (!keyword) throw util.makeError('缺少歌名，无法通过酷我搜索取链', 'business');
  var br = input.quality === 'flac' ? 1 : (input.quality === '320k' ? 5 : 7);
  var url = 'https://oiapi.net/api/Kuwo?msg=' + encodeURIComponent(keyword) + '&n=1&br=' + br;
  var resp = await ctx.request(url, {
    method: 'GET',
    headers: {
      'User-Agent': constants.USER_AGENT,
      Accept: 'application/json'
    },
    timeout: 4500
  });
  var body = util.parseJsonBody(resp, '酷我搜索接口');
  var data = (body && body.data) || body || {};
  var resultUrl = data.url || '';
  if (!resultUrl && body && typeof body.message === 'string') {
    var match = body.message.match(/音乐链接[：:]\s*(\S+)/);
    if (match) resultUrl = match[1];
  }
  if (!resultUrl) throw util.makeError('酷我搜索接口无可用链接', 'business');
  var gotSong = data.song || body.song || '';
  var gotSinger = data.singer || body.singer || '';
  if (input.name && gotSong && !util.looseMatch(input.name, gotSong)) {
    throw util.makeError('酷我搜索结果曲目信息不匹配', 'business');
  }
  if (input.singer && gotSinger && !util.looseMatch(input.singer, gotSinger)) {
    throw util.makeError('酷我搜索结果歌手信息不匹配', 'business');
  }
  return util.ensureHttpUrl(resultUrl, '酷我搜索接口');
}

var providers = [
  {
    id: 'kuwo-mobile',
    upstream: 'kuwo-mobile',
    requiresCredential: false,
    secrets: [],
    platforms: {
      kw: {
        qualities: ['128k', '320k'],
        priority: 1,
        timeoutMs: 4000,
        resolve: resolveKuwoMobile
      }
    }
  },
  {
    id: 'oiapi-kuwo',
    upstream: 'oiapi-kuwo',
    requiresCredential: false,
    secrets: [],
    platforms: {
      kw: {
        qualities: ['128k', '320k', 'flac'],
        priority: 4,
        timeoutMs: 4500,
        resolve: resolveOiapiKuwo
      }
    }
  }
];

module.exports = {
  providers: providers,
  resolveKuwoMobile: resolveKuwoMobile,
  resolveOiapiKuwo: resolveOiapiKuwo
};
