'use strict';

var constants = require('../constants');
var util = require('../util');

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
