'use strict';

var util = require('./util');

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
