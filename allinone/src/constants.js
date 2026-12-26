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
