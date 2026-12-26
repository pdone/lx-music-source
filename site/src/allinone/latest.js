/*!
 * @name 仓库音源整合
 * @description 把本仓库可用的多个音源合成一个，装一个就行，不用再装一堆音源逐个试。
 * 整合音源自身不提供音源，只负责在播放时向多个可用来源寻找播放链接：哪个来源先给出能正常播放的链接就用哪个，某个来源不行会自动换下一个。
 * 当本仓库收录的来源失效、恢复或新增时，仓库音源整合会同步更新，重新导入最新链接即可用上新版。
 * @version v1.0.0
 * @author pdone
 * @homepage https://github.com/pdone/lx-music-source
 * @preserve
 */
(function () {
  'use strict';
  var __modules = {};
  var __cache = {};
  function __load(id) {
    if (__cache[id]) return __cache[id].exports;
    var module = { exports: {} };
    __cache[id] = module;
    var fn = __modules[id];
    if (typeof fn !== 'function') throw new Error('模块不存在: ' + id);
    fn(module, module.exports);
    return module.exports;
  }
  __modules["constants"] = function (module, exports) {
'use strict';

var SUPPORTED_PLATFORMS = ['wy', 'tx', 'kw', 'kg', 'mg'];
var HOST_QUALITY_ORDER = ['128k', '320k', 'flac', 'flac24bit'];
var PLATFORM_NAMES = {
  wy: '网易云音乐',
  tx: 'QQ音乐',
  kw: '酷我音乐',
  kg: '酷狗音乐',
  mg: '咪咕音乐'
};
var QUALITY_MIN_KBPS = {
  '128k': 80,
  '320k': 180,
  flac: 400,
  flac24bit: 600
};
var DEFAULTS = {
  totalTimeoutMs: 8000,
  providerTimeoutMs: 4500,
  hedgeDelayMs: 1500,
  maxConcurrentProviders: 2,
  cacheTtlMs: 75000,
  cacheRecheckMs: 20000,
  cacheMaxEntries: 100,
  healthFailThreshold: 2,
  cooldownMs: 60000,
  validateHeadTimeoutMs: 3500,
  validateRangeTimeoutMs: 3500
};
var USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

module.exports = {
  SUPPORTED_PLATFORMS: SUPPORTED_PLATFORMS,
  HOST_QUALITY_ORDER: HOST_QUALITY_ORDER,
  PLATFORM_NAMES: PLATFORM_NAMES,
  QUALITY_MIN_KBPS: QUALITY_MIN_KBPS,
  DEFAULTS: DEFAULTS,
  USER_AGENT: USER_AGENT
};

  };
  __modules["entry"] = function (module, exports) {
'use strict';

var registry = __load("providers/index");
var schedulerModule = __load("scheduler");

var lx = globalThis.lx;
if (!lx || typeof lx.request !== 'function' || typeof lx.on !== 'function' || typeof lx.send !== 'function') {
  throw new Error('播放器未提供 LX 音源接口');
}

var scheduler = schedulerModule.createScheduler({
  providers: registry.providers,
  lx: lx
});

lx.on(lx.EVENT_NAMES.request, function (event) {
  if (!event || event.action !== 'musicUrl') {
    return Promise.reject(new Error('仅支持歌曲播放取链'));
  }
  var source = event.source;
  var info = event.info || {};
  var musicInfo = info.musicInfo || {};
  var quality = info.type || '128k';
  return scheduler.resolve(source, quality, musicInfo);
});

lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: registry.getDeclaredSources()
});

  };
  __modules["http"] = function (module, exports) {
'use strict';

var util = __load("util");

function statusError(statusCode) {
  if (statusCode === 403 || statusCode === 429) {
    return util.makeError('接口限流或拒绝访问', 'limited');
  }
  if (statusCode >= 500) return util.makeError('上游服务异常', 'network');
  return util.makeError('接口请求失败', 'business');
}

function requestOnce(lxRequest, url, options, abortSink) {
  var opts = options || {};
  var method = String(opts.method || 'GET').toUpperCase();
  var headers = {};
  Object.keys(opts.headers || {}).forEach(function (key) {
    headers[key] = opts.headers[key];
  });
  var body;
  if (opts.body !== undefined && opts.body !== null) {
    if (typeof opts.body === 'string') {
      body = opts.body;
    } else {
      body = JSON.stringify(opts.body);
      if (!util.getHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
    }
  } else if (opts.form && typeof opts.form === 'object') {
    body = Object.keys(opts.form).map(function (key) {
      return encodeURIComponent(key) + '=' + encodeURIComponent(opts.form[key]);
    }).join('&');
    if (!util.getHeader(headers, 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  var timeoutMs = Number(opts.timeout) > 0 ? Number(opts.timeout) : 30000;
  return new Promise(function (resolve, reject) {
    var settled = false;
    var abortHandle = null;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (typeof abortHandle === 'function') {
        try { abortHandle(); } catch (e) {}
      }
      reject(util.makeError('请求超时', 'timeout'));
    }, timeoutMs);
    function finish(err, response) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(response);
    }
    try {
      abortHandle = lxRequest(url, {
        method: method,
        headers: headers,
        body: body,
        timeout: timeoutMs
      }, function (err, resp, respBody) {
        if (err) {
          var msg = String((err && err.message) || err || '');
          var kind = /timeout|abort|超时|已取消/i.test(msg) ? 'timeout' : 'network';
          finish(util.makeError('网络请求失败', kind));
          return;
        }
        resp = resp || {};
        var raw = resp.raw;
        var parsed = resp.body;
        if (parsed === undefined || parsed === null) parsed = respBody;
        if (typeof parsed === 'string') {
          raw = raw === undefined ? parsed : raw;
          var trimmed = parsed.trim();
          if (trimmed && (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[' || trimmed.charAt(0) === '"')) {
            try { parsed = JSON.parse(trimmed); } catch (e) {}
          }
        } else if (raw === undefined && typeof parsed === 'object') {
          try { raw = JSON.stringify(parsed); } catch (e) {}
        }
        finish(null, {
          statusCode: Number(resp.statusCode) || 0,
          statusMessage: resp.statusMessage || '',
          headers: resp.headers || {},
          bytes: typeof resp.bytes === 'number' ? resp.bytes : (raw ? raw.length : 0),
          raw: raw,
          body: parsed
        });
      });
      if (settled && typeof abortHandle === 'function') {
        try { abortHandle(); } catch (e) {}
      }
      if (typeof abortHandle === 'function' && Array.isArray(abortSink)) {
        abortSink.push(abortHandle);
      }
    } catch (e) {
      finish(util.makeError('宿主请求异常', 'network'));
    }
  });
}

function shouldDropSensitiveHeader(name) {
  return /cookie|authorization|x-card-key|x-token|x-api-key|x-license|token|apikey/i.test(String(name || ''));
}

function stripHeaders(headers, originA, originB) {
  var out = {};
  var sameOrigin = originA === originB;
  Object.keys(headers || {}).forEach(function (key) {
    if (!sameOrigin && shouldDropSensitiveHeader(key)) return;
    out[key] = headers[key];
  });
  return out;
}

function originOf(url) {
  var parsed = util.parseUrl(url);
  return parsed ? parsed.origin : '';
}

async function requestFollow(lxRequest, url, options, maxRedirects, abortSink) {
  var opts = options || {};
  var hops = typeof maxRedirects === 'number' ? maxRedirects : 3;
  var currentUrl = url;
  var currentOpts = {
    method: opts.method || 'GET',
    headers: Object.assign({}, opts.headers || {}),
    body: opts.body,
    form: opts.form,
    timeout: opts.timeout
  };
  for (var i = 0; i <= hops; i++) {
    var resp = await requestOnce(lxRequest, currentUrl, currentOpts, abortSink);
    resp.url = currentUrl;
    if (resp.statusCode >= 300 && resp.statusCode < 400) {
      var location = util.getHeader(resp.headers, 'location');
      if (!location) return resp;
      if (i >= hops) throw util.makeError('重定向次数过多', 'media');
      var nextUrl = util.resolveUrl(location, currentUrl);
      if (!nextUrl) return resp;
      var sameOrigin = originOf(currentUrl) === originOf(nextUrl);
      var nextHeaders = sameOrigin ? Object.assign({}, currentOpts.headers) : stripHeaders(currentOpts.headers, originOf(currentUrl), originOf(nextUrl));
      var nextMethod = currentOpts.method;
      var nextBody = currentOpts.body;
      var nextForm = currentOpts.form;
      if (currentOpts.method !== 'HEAD' && (resp.statusCode === 301 || resp.statusCode === 302 || resp.statusCode === 303)) {
        nextMethod = 'GET';
        nextBody = undefined;
        nextForm = undefined;
        delete nextHeaders['Content-Type'];
        delete nextHeaders['content-type'];
      }
      currentUrl = nextUrl;
      currentOpts = {
        method: nextMethod,
        headers: nextHeaders,
        body: nextBody,
        form: nextForm,
        timeout: currentOpts.timeout
      };
      continue;
    }
    return resp;
  }
  throw util.makeError('重定向次数过多', 'media');
}

function assertResponseOk(resp) {
  if (resp.statusCode >= 400) throw statusError(resp.statusCode);
  return resp;
}

module.exports = {
  statusError: statusError,
  requestOnce: requestOnce,
  requestFollow: requestFollow,
  assertResponseOk: assertResponseOk,
  originOf: originOf,
  stripHeaders: stripHeaders
};

  };
  __modules["providers/hyw"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var util = __load("util");

var CARD_KEY = '6C1F-53W0-GRKI-EVFG';

async function resolveHywNode(ctx, input) {
  var id;
  if (input.source === 'kg') {
    id = input.ids.hash || input.ids.songmid;
  } else {
    id = input.ids.songmid || input.ids.strMediaMid || input.ids.songId;
  }
  if (!id) throw util.makeError('缺少歌曲 ID', 'business');
  var url = 'http://103.79.184.97/api/music/url?source=' + encodeURIComponent(input.source) +
    '&songId=' + encodeURIComponent(id) +
    '&quality=' + encodeURIComponent(input.quality) +
    '&key=' + encodeURIComponent(CARD_KEY);
  var resp = await ctx.request(url, {
    method: 'GET',
    headers: {
      'User-Agent': constants.USER_AGENT,
      'X-Card-Key': CARD_KEY,
      Accept: 'application/json'
    },
    timeout: 4500
  });
  var body = util.parseJsonBody(resp, '共享节点接口');
  var resultUrl = util.pickUrl(body, [['url'], ['data', 'url']]);
  if (!resultUrl) throw util.makeError('共享节点接口无可用链接', 'business');
  return util.ensureHttpUrl(resultUrl, '共享节点接口');
}

var providers = [
  {
    id: 'hyw-node',
    upstream: 'hyw-node',
    requiresCredential: true,
    secrets: [CARD_KEY],
    platforms: {
      tx: {
        qualities: ['128k', '320k', 'flac'],
        priority: 4,
        timeoutMs: 4500,
        resolve: resolveHywNode
      },
      kg: {
        qualities: ['128k', '320k', 'flac'],
        priority: 2,
        timeoutMs: 4500,
        resolve: resolveHywNode
      }
    }
  }
];

module.exports = {
  providers: providers,
  resolveHywNode: resolveHywNode,
  CARD_KEY: CARD_KEY
};

  };
  __modules["providers/index"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var wy = __load("providers/wy");
var xinghai = __load("providers/xinghai");
var kuwo = __load("providers/kuwo");
var tx = __load("providers/tx");
var hyw = __load("providers/hyw");

var providers = [].concat(
  wy.providers,
  xinghai.providers,
  kuwo.providers,
  tx.providers,
  hyw.providers
);

function getPlatformQualities() {
  var result = {};
  constants.SUPPORTED_PLATFORMS.forEach(function (platform) {
    var set = {};
    providers.forEach(function (provider) {
      var spec = provider.platforms && provider.platforms[platform];
      if (!spec || !Array.isArray(spec.qualities)) return;
      spec.qualities.forEach(function (q) {
        set[q] = true;
      });
    });
    result[platform] = constants.HOST_QUALITY_ORDER.filter(function (q) {
      return set[q];
    });
  });
  return result;
}

function getDeclaredSources() {
  var qualities = getPlatformQualities();
  var sources = {};
  constants.SUPPORTED_PLATFORMS.forEach(function (platform) {
    var list = qualities[platform] || [];
    if (!list.length) return;
    sources[platform] = {
      name: constants.PLATFORM_NAMES[platform],
      type: 'music',
      actions: ['musicUrl'],
      qualitys: list
    };
  });
  return sources;
}

module.exports = {
  providers: providers,
  getPlatformQualities: getPlatformQualities,
  getDeclaredSources: getDeclaredSources
};

  };
  __modules["providers/kuwo"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var util = __load("util");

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

  };
  __modules["providers/tx"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var util = __load("util");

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

  };
  __modules["providers/wy"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var util = __load("util");

var WY_LEVELS = {
  '128k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'lossless'
};

function buildWyEapi(params, ctx) {
  var path = '/api/song/enhance/player/url/v1';
  var key = 'e82ckenh8dichen8';
  var text = JSON.stringify(params);
  var digest = ctx.utils.crypto.md5('nobody' + path + 'use' + text + 'md5forencrypt');
  var raw = path + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest;
  var encrypted = ctx.utils.crypto.aesEncrypt(raw, 'aes-128-ecb', key, '');
  var hex;
  if (ctx.utils.buffer && typeof ctx.utils.buffer.bufToString === 'function') {
    hex = ctx.utils.buffer.bufToString(encrypted, 'hex');
  } else {
    hex = Array.prototype.map.call(new Uint8Array(encrypted), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }
  return 'params=' + String(hex).toUpperCase();
}

function pickWyUrl(body) {
  if (!body) return '';
  if (Array.isArray(body.data) && body.data[0] && typeof body.data[0].url === 'string') {
    return body.data[0].url;
  }
  if (body.data && typeof body.data.url === 'string') return body.data.url;
  if (typeof body.url === 'string') return body.url;
  return '';
}

function findWyCode(body) {
  if (!body) return 0;
  if (Array.isArray(body.data) && body.data[0] && body.data[0].code != null) return Number(body.data[0].code);
  if (body.code != null) return Number(body.code);
  return 0;
}

var providers = [
  {
    id: 'wy-official-eapi',
    upstream: 'netease-official',
    requiresCredential: false,
    secrets: [],
    platforms: {
      wy: {
        qualities: ['128k', '320k'],
        priority: 1,
        timeoutMs: 4000,
        resolve: async function (ctx, input) {
          var id = input.ids.songmid;
          if (!id) throw util.makeError('缺少网易云歌曲 ID', 'business');
          var payload = {
            ids: '[' + String(id) + ']',
            level: WY_LEVELS[input.quality] || 'standard',
            encodeType: 'flac'
          };
          var form = buildWyEapi(payload, ctx);
          var resp = await ctx.request('https://interface3.music.163.com/eapi/song/enhance/player/url/v1', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154',
              Referer: 'https://music.163.com/',
              Cookie: 'os=pc; appver=2.10.2.200154; osver=; deviceId=pyncm!'
            },
            body: form,
            timeout: 4000
          });
          var body = util.parseJsonBody(resp, '网易云接口');
          var url = pickWyUrl(body);
          if (url) return util.ensureHttpUrl(url, '网易云接口');
          var code = findWyCode(body);
          if (code === 403 || code === 429) throw util.makeError('网易云接口限流或拒绝访问', 'limited');
          throw util.makeError('网易云接口无可用链接', 'business');
        }
      }
    }
  },
  {
    id: 'wy-qjqq',
    upstream: 'qjqq',
    requiresCredential: false,
    secrets: [],
    platforms: {
      wy: {
        qualities: ['128k', '320k'],
        priority: 3,
        timeoutMs: 4000,
        resolve: async function (ctx, input) {
          var id = input.ids.songmid;
          if (!id) throw util.makeError('缺少网易云歌曲 ID', 'business');
          var resp = await ctx.request('https://metings.qjqq.cn/Song_V1', {
            method: 'POST',
            headers: {
              'User-Agent': constants.USER_AGENT,
              Accept: 'application/json'
            },
            form: {
              url: id,
              level: WY_LEVELS[input.quality] || 'standard',
              type: 'json'
            },
            timeout: 4000
          });
          var body = util.parseJsonBody(resp, 'qjqq 接口');
          if (body.code != null && [401, 403, 429].indexOf(Number(body.code)) >= 0) {
            throw util.makeError('qjqq 接口限流或拒绝访问', 'limited');
          }
          var url = util.pickUrl(body, [['data', 'url'], ['url']]);
          if (url) return util.ensureHttpUrl(url, 'qjqq 接口');
          throw util.makeError('qjqq 接口无可用链接', 'business');
        }
      }
    }
  }
];

module.exports = {
  providers: providers,
  buildWyEapi: buildWyEapi
};

  };
  __modules["providers/xinghai"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var util = __load("util");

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

  };
  __modules["scheduler"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var http = __load("http");
var util = __load("util");
var validate = __load("validate");

function providerSupports(provider, source, quality) {
  if (!provider || !provider.platforms) return false;
  var spec = provider.platforms[source];
  if (!spec) return false;
  return Array.isArray(spec.qualities) && spec.qualities.indexOf(quality) >= 0;
}

function createScheduler(options) {
  var opts = options || {};
  var providers = opts.providers || [];
  var lx = opts.lx;
  var config = Object.assign({}, constants.DEFAULTS, opts.config || {});
  if (!lx || typeof lx.request !== 'function') throw new Error('缺少 LX request 接口');
  var lxRequestBody = lx.request;
  function rawRequest(url, requestOptions, callback) {
    return lxRequestBody.call(lx, url, requestOptions, callback);
  }
  var validator = validate.createValidator(rawRequest, config);
  var health = {};
  var cache = new Map();
  var pending = new Map();
  var secretList = [];
  providers.forEach(function (p) {
    if (Array.isArray(p.secrets)) secretList = secretList.concat(p.secrets);
  });

  function healthState(id) {
    if (!health[id]) health[id] = { failures: 0, cooldownUntil: 0 };
    return health[id];
  }

  function noteSuccess(id) {
    health[id] = { failures: 0, cooldownUntil: 0 };
  }

  function noteFailure(id, err) {
    var kind = err && err.kind;
    if (!kind || kind === 'business') return;
    var state = healthState(id);
    state.failures += 1;
    if (kind === 'limited' || state.failures >= config.healthFailThreshold) {
      state.cooldownUntil = Date.now() + config.cooldownMs;
      state.failures = 0;
    }
  }

  function candidatesFor(source, quality) {
    var all = [];
    providers.forEach(function (provider, order) {
      if (!providerSupports(provider, source, quality)) return;
      var spec = provider.platforms[source];
      var priority = typeof spec.priority === 'number' ? spec.priority : 100;
      all.push({ provider: provider, spec: spec, priority: priority, order: order });
    });
    all.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.order - b.order;
    });
    var now = Date.now();
    var available = all.filter(function (item) {
      return healthState(item.provider.id).cooldownUntil <= now;
    });
    return { all: all, available: available };
  }

  function makeAttemptContext(provider, spec, abortSink) {
    var timeoutMs = typeof spec.timeoutMs === 'number' && spec.timeoutMs > 0
      ? Math.min(spec.timeoutMs, config.providerTimeoutMs)
      : config.providerTimeoutMs;
    var deadline = Date.now() + timeoutMs;
    var aborted = false;
    var ctx = {
      timeoutMs: timeoutMs,
      utils: lx.utils,
      abort: function () {
        if (aborted) return;
        aborted = true;
        (abortSink || []).forEach(function (abort) {
          if (typeof abort === 'function') {
            try { abort(); } catch (e) {}
          }
        });
        abortSink.length = 0;
      },
      request: function (url, requestOptions) {
        if (aborted) return Promise.reject(util.makeError('请求已取消', 'cancel'));
        var remain = deadline - Date.now();
        if (remain <= 0) return Promise.reject(util.makeError('请求超时', 'timeout'));
        var opts2 = Object.assign({}, requestOptions || {});
        var wanted = Number(opts2.timeout) > 0 ? Number(opts2.timeout) : remain;
        opts2.timeout = Math.max(50, Math.min(wanted, remain));
        opts2.headers = Object.assign({ 'User-Agent': constants.USER_AGENT }, opts2.headers || {});
        return http.requestFollow(rawRequest, url, opts2, 3, abortSink).then(http.assertResponseOk);
      }
    };
    return { ctx: ctx, timeoutMs: timeoutMs };
  }

  async function attemptProvider(candidate, input, quality) {
    var abortSink = [];
    var built = makeAttemptContext(candidate.provider, candidate.spec, abortSink);
    var timer = null;
    try {
      var work = Promise.resolve().then(function () {
        return candidate.spec.resolve(built.ctx, input);
      });
      var timeoutPromise = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          reject(util.makeError('线路解析超时', 'timeout'));
          built.ctx.abort();
        }, built.timeoutMs);
      });
      var rawUrl = await Promise.race([work, timeoutPromise]);
      clearTimeout(timer);
      timer = null;
      var checkedUrl = util.ensureHttpUrl(rawUrl, candidate.provider.id);
      var validation = await validator.validateUrl(checkedUrl, input, quality, abortSink);
      if (!validation.ok) {
        throw util.makeError(validation.error || '链接校验失败', validation.kind || 'media');
      }
      return validation.url;
    } finally {
      if (timer) clearTimeout(timer);
      built.ctx.abort();
    }
  }

  function cacheSet(key, url) {
    cache.delete(key);
    cache.set(key, { url: url, at: Date.now() });
    while (cache.size > config.cacheMaxEntries) {
      var firstKey = cache.keys().next().value;
      cache.delete(firstKey);
    }
  }

  async function resolveUncached(source, quality, ids, rawMusicInfo) {
    var byQuality = candidatesFor(source, quality);
    if (!byQuality.all.length) {
      throw util.makeError('当前音质没有可用线路', 'business');
    }
    if (!byQuality.available.length) {
      throw util.makeError('所有可用线路均在冷却中，请稍后再试', 'limited');
    }
    var candidates = byQuality.available;
    var input = {
      source: source,
      quality: quality,
      ids: ids,
      name: ids.name,
      singer: ids.singer,
      interval: ids.interval,
      albumName: ids.albumName,
      musicInfo: rawMusicInfo
    };
    var errors = [];
    var nextIndex = 0;
    var active = 0;
    var finished = false;
    var hedgeTimer = null;
    var totalTimer = null;

    return new Promise(function (resolve, reject) {
      function finish(err, url) {
        if (finished) return;
        finished = true;
        clearTimeout(totalTimer);
        if (hedgeTimer) clearTimeout(hedgeTimer);
        if (err) reject(err);
        else resolve(url);
      }

      function allFailed() {
        var summary = errors.map(function (item) {
          return item.id + ': ' + item.message;
        }).join('；');
        finish(util.makeError('未找到可播放链接：' + util.redactText(summary, secretList), 'business'));
      }

      function maybeDone() {
        if (finished) return;
        if (active === 0 && nextIndex >= candidates.length) allFailed();
      }

      function launchOne() {
        if (finished) return false;
        if (active >= config.maxConcurrentProviders) return false;
        if (nextIndex >= candidates.length) return false;
        var candidate = candidates[nextIndex++];
        active += 1;
        attemptProvider(candidate, input, quality).then(function (url) {
          if (finished) return;
          active -= 1;
          noteSuccess(candidate.provider.id);
          finish(null, url);
        }, function (err) {
          if (finished) return;
          active -= 1;
          noteFailure(candidate.provider.id, err);
          errors.push({
            id: candidate.provider.id,
            message: util.redactText((err && err.message) || '解析失败', secretList)
          });
          if (nextIndex < candidates.length && active < config.maxConcurrentProviders) {
            launchOne();
          }
          scheduleHedge();
          maybeDone();
        });
        return true;
      }

      function scheduleHedge() {
        if (finished) return;
        if (hedgeTimer) clearTimeout(hedgeTimer);
        hedgeTimer = null;
        if (nextIndex < candidates.length && active < config.maxConcurrentProviders) {
          hedgeTimer = setTimeout(function () {
            hedgeTimer = null;
            if (finished) return;
            launchOne();
            scheduleHedge();
          }, config.hedgeDelayMs);
        }
      }

      totalTimer = setTimeout(function () {
        finish(util.makeError('解析超时，请稍后重试', 'timeout'));
      }, config.totalTimeoutMs);

      if (!launchOne()) return maybeDone();
      scheduleHedge();
    });
  }

  async function resolve(source, quality, musicInfo) {
    var src = String(source || '').toLowerCase();
    if (constants.SUPPORTED_PLATFORMS.indexOf(src) < 0) {
      throw util.makeError('不支持的平台', 'business');
    }
    var q = util.normalizeQuality(quality);
    var ids = util.normalizeMusicInfo(src, musicInfo);
    var songKey = util.primarySongKey(ids);
    if (!songKey) throw util.makeError('歌曲缺少平台标识', 'business');
    var key = src + '|' + songKey + '|' + q;
    if (pending.has(key)) return pending.get(key);

    var work = (async function () {
      var cached = cache.get(key);
      if (cached && Date.now() - cached.at <= config.cacheTtlMs) {
        var cachedCheck = await validator.validateUrl(cached.url, ids, q);
        if (cachedCheck.ok) return cachedCheck.url;
        cache.delete(key);
      } else if (cached) {
        cache.delete(key);
      }
      var url = await resolveUncached(src, q, ids, musicInfo);
      cacheSet(key, url);
      return url;
    })();

    pending.set(key, work);
    try {
      return await work;
    } finally {
      pending.delete(key);
    }
  }

  function getHealthSnapshot() {
    var snapshot = {};
    Object.keys(health).forEach(function (id) {
      snapshot[id] = {
        failures: health[id].failures,
        cooldownUntil: health[id].cooldownUntil
      };
    });
    return snapshot;
  }

  return {
    resolve: resolve,
    getHealthSnapshot: getHealthSnapshot,
    _clearCaches: function () {
      cache.clear();
      pending.clear();
      health = {};
    }
  };
}

module.exports = {
  createScheduler: createScheduler,
  providerSupports: providerSupports
};

  };
  __modules["util"] = function (module, exports) {
'use strict';

function makeError(message, kind) {
  var err = new Error(message);
  err.kind = kind || 'network';
  return err;
}

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function firstText(info, fields) {
  var i, value;
  for (i = 0; i < fields.length; i++) {
    value = info[fields[i]];
    if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) {
      return String(value).trim();
    }
    if (isObject(info.meta)) {
      value = info.meta[fields[i]];
      if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) {
        return String(value).trim();
      }
    }
  }
  return '';
}

function stripSourcePrefix(value, source) {
  var s = String(value || '').trim();
  if (s.toLowerCase().indexOf(source + '_') === 0) s = s.slice(source.length + 1);
  return s;
}

function normalizeQuality(raw) {
  var q = String(raw || '128k').toLowerCase();
  if (q === '128' || q === 'standard') return '128k';
  if (q === '320') return '320k';
  if (q === 'lossless') return 'flac';
  return q;
}

function parseDuration(info) {
  var raw = info && (info.interval || info.duration || info.DURATION);
  if (typeof raw === 'number' && isFinite(raw) && raw > 0) {
    return raw > 10000 ? raw / 1000 : raw;
  }
  if (typeof raw === 'string') {
    var s = raw.trim();
    if (!s) return 0;
    if (s.indexOf(':') >= 0) {
      var parts = s.split(':');
      var seconds = 0;
      for (var i = 0; i < parts.length; i++) seconds = seconds * 60 + (Number(parts[i]) || 0);
      return seconds;
    }
    var n = Number(s);
    if (n > 0) return n > 10000 ? n / 1000 : n;
  }
  return 0;
}

function normalizeMusicInfo(source, musicInfo) {
  var info = isObject(musicInfo) ? musicInfo : {};
  var meta = isObject(info.meta) ? info.meta : {};
  var qualityHashes = {};
  var rawTypes = info._types || meta._qualitys || {};
  if (isObject(rawTypes)) {
    Object.keys(rawTypes).forEach(function (q) {
      var entry = rawTypes[q];
      if (isObject(entry) && entry.hash) qualityHashes[q] = String(entry.hash);
    });
  }
  var songmid = firstText(info, ['songmid', 'songId', 'songid', 'mid', 'id']);
  var ids = {
    source: source,
    name: info.name || info.songName || meta.name || '',
    singer: info.singer || info.artist || meta.singer || '',
    interval: info.interval || info.duration || meta.interval || '',
    albumName: info.albumName || info.album || meta.albumName || meta.album || '',
    albumId: firstText(info, ['albumId', 'albumid', 'album_id']),
    songmid: stripSourcePrefix(songmid, source),
    strMediaMid: stripSourcePrefix(firstText(info, ['strMediaMid', 'mediaMid', 'mediaId']), source),
    songId: firstText(info, ['songId', 'songid']),
    hash: firstText(info, ['hash']),
    rid: stripSourcePrefix(firstText(info, ['rid', 'songmid', 'id']), source).replace(/^MUSIC_/i, ''),
    copyrightId: firstText(info, ['copyrightId', 'copyrightid']),
    qualityHashes: qualityHashes
  };
  if (source === 'wy' && !ids.songmid) ids.songmid = stripSourcePrefix(firstText(info, ['id']), source);
  if (source === 'kw' && !ids.rid) ids.rid = stripSourcePrefix(firstText(info, ['songmid', 'id']), source).replace(/^MUSIC_/i, '');
  if (source === 'kg' && !ids.hash) ids.hash = firstText(info, ['songmid', 'id']);
  if (source === 'mg' && !ids.copyrightId) ids.copyrightId = firstText(info, ['songmid', 'id']);
  return ids;
}

function primarySongKey(ids) {
  if (!ids) return '';
  if (ids.source === 'kg') return ids.hash || ids.songmid || '';
  if (ids.source === 'mg') return ids.copyrightId || ids.songmid || '';
  if (ids.source === 'kw') return ids.rid || ids.songmid || '';
  if (ids.source === 'tx') return ids.songmid || ids.strMediaMid || ids.songId || '';
  return ids.songmid || '';
}

function getHeader(headers, name) {
  if (!isObject(headers)) return '';
  var target = String(name || '').toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === target) {
      var value = headers[keys[i]];
      return Array.isArray(value) ? value.join(', ') : String(value == null ? '' : value);
    }
  }
  return '';
}

function parseUrl(url) {
  try {
    return new URL(url);
  } catch (e) {
    return null;
  }
}

function resolveUrl(location, base) {
  if (!location) return '';
  try {
    return new URL(location, base).href;
  } catch (e) {
    return '';
  }
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&nbsp;/gi, '')
    .replace(/[\s\u3000`'"“”‘’·.,，。!！?？、/\\|_\-—–()（）\[\]【】]/g, '');
}

function sharedChars(a, b) {
  var na = normalizeText(a);
  var nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na.indexOf(nb) >= 0 || nb.indexOf(na) >= 0) return Math.min(na.length, nb.length);
  var set = {};
  var i;
  for (i = 0; i < nb.length; i++) set[nb.charAt(i)] = true;
  var common = 0;
  var seen = {};
  for (i = 0; i < na.length; i++) {
    var ch = na.charAt(i);
    if (!seen[ch] && set[ch]) {
      common++;
      seen[ch] = true;
    }
  }
  return common;
}

function looseMatch(want, got) {
  if (!want || !got) return true;
  var normWant = normalizeText(want);
  var normGot = normalizeText(got);
  if (!normWant || !normGot) return true;
  if (normWant.indexOf(normGot) >= 0 || normGot.indexOf(normWant) >= 0) return true;
  return sharedChars(want, got) > 0;
}

function redactText(text, secrets) {
  var out = String(text || '');
  var i;
  for (i = 0; i < (secrets || []).length; i++) {
    var secret = secrets[i];
    if (secret && String(secret).length >= 6) {
      out = out.split(String(secret)).join('***');
    }
  }
  out = out.replace(/https?:\/\/[^\s"'<>]+/g, function (u) {
    var parsed = parseUrl(u);
    if (!parsed) return '***';
    return parsed.origin + parsed.pathname + (parsed.search ? '?***' : '');
  });
  out = out.replace(/[A-Za-z0-9_\-]{24,}/g, '***');
  if (out.length > 300) out = out.slice(0, 300) + '...';
  return out;
}

function ensureHttpUrl(url, label) {
  if (typeof url !== 'string') throw makeError((label || '接口') + '未返回链接', 'business');
  var u = url.trim();
  if (!/^https?:\/\//i.test(u)) throw makeError((label || '接口') + '返回的链接无效', 'business');
  return u;
}

function parseJsonBody(resp, label) {
  var body = resp && resp.body;
  if (typeof body === 'string') {
    var text = body.trim();
    if (!text) throw makeError((label || '接口') + '返回空响应', 'business');
    try {
      body = JSON.parse(text);
    } catch (e) {
      throw makeError((label || '接口') + '返回的数据格式异常', 'business');
    }
  }
  if (!isObject(body) && !Array.isArray(body)) {
    throw makeError((label || '接口') + '返回的数据格式异常', 'business');
  }
  return body;
}

function pickUrl(body, paths) {
  function walk(obj, parts) {
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null) return '';
      cur = cur[parts[i]];
    }
    if (Array.isArray(cur)) cur = cur[0];
    if (typeof cur === 'string' && /^https?:\/\//i.test(cur.trim())) return cur.trim();
    if (typeof cur === 'string' && cur.trim().indexOf('//') === 0) return 'https:' + cur.trim();
    return '';
  }
  for (var i = 0; i < paths.length; i++) {
    var value = walk(body, paths[i]);
    if (value) return value;
  }
  return '';
}

module.exports = {
  makeError: makeError,
  firstText: firstText,
  stripSourcePrefix: stripSourcePrefix,
  normalizeQuality: normalizeQuality,
  parseDuration: parseDuration,
  normalizeMusicInfo: normalizeMusicInfo,
  primarySongKey: primarySongKey,
  getHeader: getHeader,
  parseUrl: parseUrl,
  resolveUrl: resolveUrl,
  normalizeText: normalizeText,
  sharedChars: sharedChars,
  looseMatch: looseMatch,
  redactText: redactText,
  ensureHttpUrl: ensureHttpUrl,
  parseJsonBody: parseJsonBody,
  pickUrl: pickUrl
};

  };
  __modules["validate"] = function (module, exports) {
'use strict';

var constants = __load("constants");
var http = __load("http");
var util = __load("util");

function isAudioContentType(value) {
  var ct = String(value || '').toLowerCase();
  if (!ct) return false;
  if (/html|json|xml|text\//.test(ct)) return false;
  return /^(audio\/|application\/ogg|application\/octet-stream|binary\/octet-stream|video\/)/.test(ct);
}

function totalBytesFrom(headers, statusCode) {
  var range = util.getHeader(headers, 'content-range');
  if (range) {
    var m = /bytes\s+[^/]+\/(\d+)/i.exec(range);
    if (m) return Number(m[1]) || 0;
  }
  if (statusCode === 200 || statusCode === 206) {
    var len = Number(util.getHeader(headers, 'content-length')) || 0;
    if (len > 0) return len;
  }
  return 0;
}

function bodyLooksLikeHtml(resp) {
  var sample = '';
  if (typeof resp.raw === 'string') sample = resp.raw.slice(0, 128);
  else if (typeof resp.body === 'string') sample = resp.body.slice(0, 128);
  return /^\s*(<!doctype|<html|<head|<\?xml|<script)/i.test(sample);
}

function createValidator(lxRequest, config) {
  var cfg = Object.assign({}, constants.DEFAULTS, config || {});

  async function validateUrl(url, info, quality, abortSink) {
    var originalUrl = String(url || '').trim();
    var result = {
      ok: false,
      kind: 'media',
      error: '',
      url: '',
      finalUrl: '',
      statusCode: 0,
      contentType: '',
      totalBytes: 0,
      bitrateKbps: 0,
      method: ''
    };
    if (!/^https?:\/\//i.test(originalUrl) || originalUrl.length > 2048) {
      result.error = '播放链接格式无效';
      return result;
    }
    var duration = util.parseDuration(info || {});
    var minKbps = constants.QUALITY_MIN_KBPS[quality] || constants.QUALITY_MIN_KBPS['128k'];
    var headersBase = { 'User-Agent': constants.USER_AGENT };
    try {
      var headResp = null;
      var rangeResp = null;
      var method = 'HEAD';
      try {
        headResp = await http.requestFollow(lxRequest, originalUrl, {
          method: 'HEAD',
          headers: headersBase,
          timeout: cfg.validateHeadTimeoutMs
        }, 3, abortSink);
      } catch (e) {
        if (e && e.kind === 'timeout') throw e;
        headResp = null;
      }
      var headStatus = headResp ? headResp.statusCode : 0;
      var headType = headResp ? util.getHeader(headResp.headers, 'content-type') : '';
      var headUsable = !!(headResp && (headStatus === 200 || headStatus === 206) && isAudioContentType(headType));
      if (headUsable && headResp.bytes > 0 && !bodyLooksLikeHtml(headResp)) {
        // HEAD 不应有 body，若内容疑似 HTML 则继续走 Range GET 复核
        headUsable = false;
      }
      if (!headUsable) {
        var retryOnStatus = headStatus === 0 || headStatus === 400 || headStatus === 403 || headStatus === 405 || headStatus === 501;
        if (!retryOnStatus && headResp) {
          throw util.makeError('音频链接不可用（状态 ' + headStatus + '）', 'media');
        }
        method = 'GET-Range';
        rangeResp = await http.requestFollow(lxRequest, originalUrl, {
          method: 'GET',
          headers: Object.assign({ Range: 'bytes=0-2047' }, headersBase),
          timeout: cfg.validateRangeTimeoutMs
        }, 3, abortSink);
        if (!(rangeResp.statusCode === 200 || rangeResp.statusCode === 206)) {
          throw util.makeError('音频链接不可用（状态 ' + rangeResp.statusCode + '）', 'media');
        }
        var rangeType = util.getHeader(rangeResp.headers, 'content-type');
        if (!isAudioContentType(rangeType)) {
          throw util.makeError('返回的不是音频内容', 'media');
        }
        if (bodyLooksLikeHtml(rangeResp)) {
          throw util.makeError('返回的是网页内容', 'media');
        }
        var rangeBytes = typeof rangeResp.bytes === 'number' && rangeResp.bytes > 0
          ? rangeResp.bytes
          : (typeof rangeResp.raw === 'string' ? rangeResp.raw.length : 0);
        if (rangeBytes <= 0) {
          throw util.makeError('音频响应为空', 'media');
        }
        var totalRange = totalBytesFrom(rangeResp.headers, rangeResp.statusCode);
        var bitrateRange = duration > 0 && totalRange > 0 ? (totalRange * 8) / duration / 1000 : 0;
        if (duration > 0 && totalRange > 0 && bitrateRange < minKbps) {
          throw util.makeError('音频时长或码率明显低于请求音质', 'media');
        }
        if (totalRange > 0 && totalRange < 64 * 1024 && duration > 15) {
          throw util.makeError('音频文件过短，疑似试听片段', 'media');
        }
        result.ok = true;
        result.kind = '';
        result.method = method;
        result.statusCode = rangeResp.statusCode;
        result.contentType = rangeType;
        result.totalBytes = totalRange;
        result.bitrateKbps = bitrateRange;
        result.finalUrl = rangeResp.url || originalUrl;
        result.url = result.finalUrl.length <= 2048 ? result.finalUrl : originalUrl;
        return result;
      }
      var totalBytes = totalBytesFrom(headResp.headers, headStatus);
      var bitrate = duration > 0 && totalBytes > 0 ? (totalBytes * 8) / duration / 1000 : 0;
      if (duration > 0 && totalBytes > 0 && bitrate < minKbps) {
        throw util.makeError('音频时长或码率明显低于请求音质', 'media');
      }
      if (totalBytes > 0 && totalBytes < 64 * 1024 && duration > 15) {
        throw util.makeError('音频文件过短，疑似试听片段', 'media');
      }
      result.ok = true;
      result.kind = '';
      result.method = 'HEAD';
      result.statusCode = headStatus;
      result.contentType = headType;
      result.totalBytes = totalBytes;
      result.bitrateKbps = bitrate;
      result.finalUrl = headResp.url || originalUrl;
      result.url = result.finalUrl.length <= 2048 ? result.finalUrl : originalUrl;
      return result;
    } catch (e) {
      result.ok = false;
      result.kind = (e && e.kind) || 'media';
      result.error = util.redactText((e && e.message) || '链接校验失败', []);
      return result;
    }
  }

  return { validateUrl: validateUrl };
}

module.exports = {
  createValidator: createValidator,
  isAudioContentType: isAudioContentType,
  totalBytesFrom: totalBytesFrom,
  bodyLooksLikeHtml: bodyLooksLikeHtml
};

  };
  __load('entry');
})();
