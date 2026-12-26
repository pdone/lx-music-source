'use strict';

var registry = require('./providers/index');
var schedulerModule = require('./scheduler');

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
