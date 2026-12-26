'use strict';

var constants = require('./constants');
var http = require('./http');
var util = require('./util');
var validate = require('./validate');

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
