'use strict';

var constants = require('../constants');
var wy = require('./wy');
var xinghai = require('./xinghai');
var kuwo = require('./kuwo');
var tx = require('./tx');
var hyw = require('./hyw');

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
