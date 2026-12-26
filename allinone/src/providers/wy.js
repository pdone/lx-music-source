'use strict';

var constants = require('../constants');
var util = require('../util');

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
