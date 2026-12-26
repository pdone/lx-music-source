import fs from 'fs';
import path from 'path';
import vm from 'vm';
import crypto from 'crypto';
import zlib from 'zlib';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const aggregateUtil = require(path.join(REPO_ROOT, 'allinone', 'src', 'util.js'));
const aggregateRegistry = require(path.join(REPO_ROOT, 'allinone', 'src', 'providers', 'index.js'));

let unhandledRejectionCount = 0;
process.on('unhandledRejection', () => {
  unhandledRejectionCount += 1;
});

export const QUALITY_MIN_KBPS = {
  '128k': 80,
  '320k': 180,
  flac: 400,
  flac24bit: 600,
};
const SUPPORTED_PLATFORMS = ['wy', 'tx', 'kw', 'kg', 'mg'];
const EVENTS = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

export function getRepoRoot() {
  return REPO_ROOT;
}

export function getAggregateProviders() {
  return aggregateRegistry.providers;
}

export function getAggregateDeclaredSources() {
  return aggregateRegistry.getDeclaredSources();
}

export function getUnhandledRejectionCount() {
  return unhandledRejectionCount;
}

export function normalizeQuality(q) {
  return aggregateUtil.normalizeQuality(q);
}

export function platformOfUrl(u) {
  let host = '';
  try {
    host = new URL(u).host.toLowerCase();
  } catch (e) {
    return '';
  }
  if (/kuwo\.(cn|com)$/.test(host) || host.includes('.kuwo.')) return 'kw';
  if (host.includes('.126.net') || host.includes('163.com')) return 'wy';
  if (host.includes('qqmusic') || /(^|\.)qq\.com$/.test(host)) return 'tx';
  if (host.includes('kugou')) return 'kg';
  if (host.includes('migu')) return 'mg';
  return '';
}

function safeHost(u) {
  try { return new URL(u).host; } catch (e) { return ''; }
}
function safePath(u) {
  try { return new URL(u).pathname; } catch (e) { return ''; }
}
export function endpointOf(u) {
  const host = safeHost(u);
  const p = safePath(u).replace(/\/+$/, '') || '/';
  return host ? host + p : '';
}

function parseDuration(info) {
  return aggregateUtil.parseDuration(info || {});
}

function headerOf(headers, name) {
  const target = String(name || '').toLowerCase();
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === target) {
      const v = headers[key];
      return Array.isArray(v) ? v.join(', ') : String(v == null ? '' : v);
    }
  }
  return '';
}

function totalBytesOf(headers, status) {
  const range = headerOf(headers, 'content-range');
  if (range) {
    const m = /bytes\s+[^/]+\/(\d+)/i.exec(range);
    if (m) return Number(m[1]) || 0;
  }
  const len = Number(headerOf(headers, 'content-length')) || 0;
  return len > 0 ? len : 0;
}

export async function validateUrl(url, info, quality, options = {}) {
  const out = {
    ok: false,
    status: null,
    contentType: '',
    bytesRead: 0,
    totalBytes: 0,
    bitrateKbps: 0,
    error: '',
    finalUrl: '',
    urlPlatform: '',
    rangeIgnored: false,
  };
  const original = String(url || '').trim();
  if (!/^https?:\/\//i.test(original) || original.length > 2048) {
    out.error = 'invalid-url-format';
    return out;
  }
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    const res = await fetch(original, {
      method: 'GET',
      headers: { Range: 'bytes=0-2047', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: controller.signal,
    });
    out.status = res.status;
    out.contentType = headerOf(Object.fromEntries(res.headers.entries()), 'content-type');
    out.finalUrl = res.url;
    out.urlPlatform = platformOfUrl(res.url || original);
    const total = totalBytesOf(Object.fromEntries(res.headers.entries()), res.status);
    const ct = out.contentType.toLowerCase();
    const isAudioCt = /audio|octet-stream|application\/ogg|mpegurl/.test(ct);
    const isTextLike = /html|json|text\//.test(ct);
    if (!(res.status === 200 || res.status === 206) || !isAudioCt || isTextLike) {
      if (res.body && typeof res.body.cancel === 'function') {
        try { await res.body.cancel(); } catch (e) {}
      }
      out.error = `bad-response status=${res.status} ct=${ct}`;
      return out;
    }
    const contentLength = Number(headerOf(Object.fromEntries(res.headers.entries()), 'content-length')) || 0;
    if (res.status === 200 && contentLength > 8192 && res.body && typeof res.body.cancel === 'function') {
      // 服务器忽略 Range 且返回整首文件时只做头部校验，避免下载整首
      out.rangeIgnored = true;
      await res.body.cancel();
      out.totalBytes = total || contentLength;
      applyQualityChecks(out, info, quality);
      return out;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    out.bytesRead = buf.length;
    if (buf.length <= 0) {
      out.error = 'empty-body';
      return out;
    }
    const sample = buf.subarray(0, 128).toString('utf8');
    if (/^\s*(<!doctype|<html|<head|<\?xml)/i.test(sample)) {
      out.error = 'html-body';
      return out;
    }
    out.totalBytes = total || (res.status === 200 ? buf.length : 0);
    const bitrate = applyQualityChecks(out, info, quality);
    if (!bitrate.ok) return out;
    return out;
  } catch (e) {
    out.error = e && e.name === 'AbortError' ? 'timeout' : ((e && e.message) || String(e));
    return out;
  } finally {
    clearTimeout(timer);
  }
}

function applyQualityChecks(out, info, quality) {
  const duration = parseDuration(info);
  const minKbps = QUALITY_MIN_KBPS[quality] || QUALITY_MIN_KBPS['128k'];
  const bitrate = duration > 0 && out.totalBytes > 0 ? (out.totalBytes * 8) / duration / 1000 : 0;
  out.bitrateKbps = bitrate;
  if (duration > 0 && out.totalBytes > 0 && bitrate < minKbps) {
    out.error = `bitrate-too-low:${bitrate.toFixed(1)}kbps<${minKbps}`;
    out.ok = false;
    return out;
  }
  if (duration > 15 && out.totalBytes > 0 && out.totalBytes < 64 * 1024) {
    out.error = 'preview-too-short';
    out.ok = false;
    return out;
  }
  out.ok = true;
  out.error = '';
  return out;
}

export function makeNodeUtils() {
  return {
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        let useMode = mode;
        let useIv = iv;
        if (/ecb/i.test(mode)) {
          useMode = 'aes-128-ecb';
          useIv = null;
        }
        const cipher = crypto.createCipheriv(useMode, key, useIv);
        return Buffer.concat([cipher.update(buffer), cipher.final()]);
      },
      rsaEncrypt(buffer, key) {
        const padded = Buffer.concat([Buffer.alloc(128 - buffer.length), buffer]);
        return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, padded);
      },
      randomBytes(size) { return crypto.randomBytes(size); },
      md5(str) { return crypto.createHash('md5').update(str).digest('hex'); },
    },
    buffer: {
      from(...args) { return Buffer.from(...args); },
      bufToString(buf, format) { return Buffer.from(buf, 'binary').toString(format); },
    },
    zlib: {
      inflate(buf) { return new Promise((resolve, reject) => zlib.inflate(buf, (err, data) => err ? reject(new Error(err.message)) : resolve(data))); },
      deflate(data) { return new Promise((resolve, reject) => zlib.deflate(data, (err, buf) => err ? reject(new Error(err.message)) : resolve(buf))); },
    },
  };
}

function parseMeta(text, fallback) {
  const head = (text.match(/\/\*[\s\S]*?\*\//) || [''])[0];
  const pick = (k) => {
    const m = head.match(new RegExp('@' + k + '\\s+([^\\r\\n*]+)'));
    return m ? m[1].trim() : '';
  };
  return {
    name: pick('name') || (fallback && fallback.name) || '',
    description: pick('description') || (fallback && fallback.description) || '',
    version: pick('version') || (fallback && fallback.version) || '',
    author: pick('author') || (fallback && fallback.author) || '',
    homepage: pick('homepage') || (fallback && fallback.homepage) || '',
  };
}

export function createScriptSession(options) {
  const scriptText = String(options.script || '');
  const meta = options.meta || {};
  const maxRequestTimeoutMs = Number(options.maxRequestTimeoutMs) > 0 ? Number(options.maxRequestTimeoutMs) : 12000;
  const logs = [];
  const requests = [];
  const state = { requestHandler: null, inited: null, updateAlert: null, initResolve: null };
  const initPromise = new Promise((resolve) => { state.initResolve = resolve; });
  const log = (...args) => {
    const line = args.map((x) => {
      if (typeof x === 'string') return x;
      try { return JSON.stringify(x); } catch (e) { return String(x); }
    }).join(' ');
    if (logs.length < 500) logs.push(line);
  };

  function request(url, reqOpts, callback) {
    reqOpts = reqOpts || {};
    const method = String(reqOpts.method || 'get').toUpperCase();
    const headers = Object.assign({}, reqOpts.headers || {});
    let body;
    if (reqOpts.body !== undefined && reqOpts.body !== null) {
      if (typeof reqOpts.body === 'string' || Buffer.isBuffer(reqOpts.body)) body = reqOpts.body;
      else body = JSON.stringify(reqOpts.body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    } else if (reqOpts.form && typeof reqOpts.form === 'object') {
      body = new URLSearchParams(reqOpts.form).toString();
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const rec = {
      id: requests.length,
      url: String(url),
      endpoint: endpointOf(url),
      host: safeHost(url),
      method,
      t0: Date.now(),
      ms: null,
      status: null,
      ok: false,
      error: null,
      aborted: false,
      bytes: 0,
      contentType: '',
      location: '',
      bodyText: '',
      bodySource: (() => {
        try {
          const o = typeof reqOpts.body === 'string' ? JSON.parse(reqOpts.body) : reqOpts.body;
          return o && (o.source || o.type) ? String(o.source || o.type) : '';
        } catch (e) {
          return (reqOpts.form && reqOpts.form.type) || '';
        }
      })(),
    };
    requests.push(rec);
    const timeout = Math.min(Number(reqOpts.timeout) > 0 ? Number(reqOpts.timeout) : 30000, maxRequestTimeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeout);
    let settled = false;
    const finish = (err, resp, respBody) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rec.ms = Date.now() - rec.t0;
      if (err) {
        rec.error = err.message || String(err);
        if (rec.aborted) rec.error = 'aborted';
      } else if (resp) {
        rec.status = resp.statusCode;
        rec.ok = resp.statusCode >= 200 && resp.statusCode < 400;
        rec.bytes = resp.bytes || 0;
        rec.contentType = headerOf(resp.headers, 'content-type');
        rec.location = headerOf(resp.headers, 'location');
      }
      try {
        callback.call(null, err || null, resp || null, respBody !== undefined ? respBody : (resp ? resp.body : null));
      } catch (e) {
        log('callback error: ' + e.message);
      }
    };
    (async () => {
      try {
        if (rec.aborted) throw new Error('aborted');
        const res = await fetch(rec.url, { method, headers, body, redirect: 'manual', signal: controller.signal });
        const buf = Buffer.from(await res.arrayBuffer());
        const raw = buf.toString('utf8');
        let parsed = raw;
        try { parsed = JSON.parse(raw); } catch (e) {}
        const respHeaders = {};
        res.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
        const resp = {
          statusCode: res.status,
          statusMessage: res.statusText,
          headers: respHeaders,
          bytes: buf.length,
          raw,
          body: parsed,
        };
        rec.bodyText = raw.slice(0, 300000);
        finish(null, resp, parsed);
      } catch (e) {
        const msg = e && e.name === 'AbortError' ? 'request timeout' : ((e && e.cause && e.cause.message) || (e && e.message) || String(e));
        finish(new Error(msg), null, null);
      }
    })();
    return () => {
      rec.aborted = true;
      try { controller.abort(new Error('aborted')); } catch (e) {}
    };
  }

  const lx = {
    EVENT_NAMES: EVENTS,
    request,
    send(eventName, data) {
      if (eventName === EVENTS.inited) {
        state.inited = data;
        log('[inited] ' + JSON.stringify(data && data.sources ? Object.keys(data.sources) : []));
        if (state.initResolve) state.initResolve();
        return Promise.resolve();
      }
      if (eventName === EVENTS.updateAlert) {
        state.updateAlert = data;
        return Promise.resolve();
      }
      return Promise.reject(new Error('The event is not supported: ' + eventName));
    },
    on(eventName, handler) {
      if (eventName === EVENTS.request) {
        state.requestHandler = handler;
        return Promise.resolve();
      }
      return Promise.reject(new Error('The event is not supported: ' + eventName));
    },
    utils: makeNodeUtils(),
    currentScriptInfo: Object.assign({ rawScript: scriptText }, parseMeta(scriptText, meta)),
    version: '2.0.0',
    env: 'desktop',
  };

  const sandbox = {
    lx,
    console: {
      log: (...a) => log('[console.log]', ...a),
      warn: (...a) => log('[console.warn]', ...a),
      error: (...a) => log('[console.error]', ...a),
      info: (...a) => log('[console.info]', ...a),
      debug: (...a) => log('[console.debug]', ...a),
    },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Buffer, URL, URLSearchParams, TextEncoder, TextDecoder,
    atob, btoa, structuredClone, AbortController, AbortSignal,
    crypto: globalThis.crypto,
    process: { env: {}, platform: 'win32', version: 'v22.0.0' },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.document = { currentScript: null };', ctx);
  let loadError = null;
  try {
    vm.runInContext(scriptText, ctx, { filename: meta.name || 'lx-source.js', timeout: 20000 });
  } catch (e) {
    loadError = e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e);
  }

  return {
    logs,
    requests,
    state,
    loadError,
    meta: lx.currentScriptInfo,
    async init(timeoutMs) {
      if (loadError) return false;
      await Promise.race([initPromise, new Promise((resolve) => setTimeout(resolve, timeoutMs || 3000))]);
      return !!state.inited;
    },
    async resolve(platform, quality, musicInfo, timeoutMs) {
      const marker = requests.length;
      if (!state.requestHandler) return { error: 'no-request-handler', resolveMs: 0, requests: [] };
      const t0 = Date.now();
      try {
        const p = Promise.resolve(state.requestHandler({
          source: platform,
          action: 'musicUrl',
          info: { type: quality, musicInfo },
        }));
        const url = await Promise.race([
          p,
          new Promise((_, reject) => setTimeout(() => reject(new Error('harness-timeout')), timeoutMs || 10000)),
        ]);
        return { url, resolveMs: Date.now() - t0, error: null, requests: requests.slice(marker) };
      } catch (e) {
        return { error: e && e.message ? e.message : String(e), resolveMs: Date.now() - t0, requests: requests.slice(marker) };
      }
    },
  };
}

export function attributeSuccess(finalUrl, reqs) {
  const nonHead = (reqs || []).filter((r) => r.method !== 'HEAD');
  const candidates = nonHead.filter((r) => r.ok && r.url !== finalUrl);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const r = candidates[i];
    if (!r.bodyText || !finalUrl) continue;
    const normalized = r.bodyText.replace(/\\u0026/gi, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    if (r.bodyText.includes(finalUrl) || normalized.includes(finalUrl)) {
      return { endpoint: r.endpoint, host: r.host, path: safePath(r.url), requestUrl: r.url, ms: r.ms, status: r.status, source: r.bodySource || '', matchedBy: 'body-exact', requestId: r.id };
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    const r = candidates[i];
    if (r.location && (r.location === finalUrl || finalUrl.startsWith(r.location))) {
      return { endpoint: r.endpoint, host: r.host, path: safePath(r.url), requestUrl: r.url, ms: r.ms, status: r.status, source: r.bodySource || '', matchedBy: 'location-exact', requestId: r.id };
    }
  }
  const fhost = safeHost(finalUrl);
  if (fhost) {
    const sameHost = candidates.filter((r) => r.host === fhost);
    if (sameHost.length) {
      const r = sameHost[sameHost.length - 1];
      return { endpoint: r.endpoint, host: r.host, path: safePath(r.url), requestUrl: r.url, ms: r.ms, status: r.status, source: r.bodySource || '', matchedBy: 'host-match', requestId: r.id };
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    const r = candidates[i];
    if (r.url.length > 12 && finalUrl.startsWith(r.url)) {
      return { endpoint: r.endpoint, host: r.host, path: safePath(r.url), requestUrl: r.url, ms: r.ms, status: r.status, source: r.bodySource || '', matchedBy: 'url-prefix', requestId: r.id };
    }
  }
  const noise = /(version|update|ip\.php|connect|health|survey)/i;
  const fallback = candidates.filter((r) => !noise.test(r.endpoint) && !/update|version|check|survey/i.test(String(r.url || '')));
  if (fallback.length) {
    const r = fallback[fallback.length - 1];
    return { endpoint: r.endpoint, host: r.host, path: safePath(r.url), requestUrl: r.url, ms: r.ms, status: r.status, source: r.bodySource || '', matchedBy: 'last-ok', requestId: r.id };
  }
  return null;
}

function compactRequests(reqs) {
  return (reqs || []).map((r) => ({
    id: r.id,
    endpoint: r.endpoint,
    host: r.host,
    method: r.method,
    status: r.status,
    ms: r.ms,
    ok: r.ok,
    error: r.error,
    aborted: r.aborted,
    bytes: r.bytes,
    contentType: r.contentType,
    location: r.location,
    bodySource: r.bodySource,
  }));
}

export async function runScriptMode(options) {
  const { scripts, songs, platforms, quality, rounds, timeoutMs = 10000, initTimeoutMs = 3000, onProgress } = options;
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    for (const script of scripts) {
      const session = createScriptSession(script);
      await session.init(initTimeoutMs);
      if (session.loadError) {
        const result = {
          mode: 'script', round, platform: '', quality, source: script.name,
          error: 'load-error: ' + session.loadError, requests: [],
        };
        results.push(result);
        if (onProgress) onProgress(result);
        continue;
      }
      const declared = (session.state.inited && session.state.inited.sources) || {};
      for (const platform of platforms) {
        if (!Object.prototype.hasOwnProperty.call(declared, platform)) continue;
        for (const musicInfo of (songs[platform] || [])) {
          const r = await session.resolve(platform, quality, musicInfo, timeoutMs);
          const result = {
            mode: 'script',
            round,
            source: script.name,
            platform,
            quality,
            songId: musicInfo.songmid != null ? String(musicInfo.songmid) : '',
            songName: musicInfo.name || '',
            singer: musicInfo.singer || '',
            resolveMs: r.resolveMs,
            url: r.url || null,
            error: r.error || null,
            validation: null,
            attribution: null,
            crossPlatform: false,
            requests: compactRequests(r.requests),
          };
          if (r.url) {
            result.validation = await validateUrl(r.url, musicInfo, quality);
            result.attribution = attributeSuccess(r.url, r.requests || []);
            result.crossPlatform = !!(result.validation.ok && result.validation.urlPlatform && result.validation.urlPlatform !== platform);
          }
          results.push(result);
          if (onProgress) onProgress(result);
        }
      }
    }
  }
  return results;
}

async function providerHttpRequest(url, options = {}) {
  const timeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : 10000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    const headers = Object.assign({}, options.headers || {});
    let body;
    if (options.body !== undefined && options.body !== null) {
      if (typeof options.body === 'string') body = options.body;
      else {
        body = JSON.stringify(options.body);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
      }
    } else if (options.form && typeof options.form === 'object') {
      body = new URLSearchParams(options.form).toString();
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const res = await fetch(url, {
      method: String(options.method || 'GET').toUpperCase(),
      headers,
      body,
      redirect: 'follow',
      signal: controller.signal,
    });
    const raw = await res.text();
    let parsed = raw;
    try { parsed = JSON.parse(raw); } catch (e) {}
    const headersObj = {};
    res.headers.forEach((v, k) => { headersObj[k.toLowerCase()] = v; });
    if (res.status >= 400) {
      const err = new Error('HTTP ' + res.status);
      err.kind = res.status === 403 || res.status === 429 ? 'limited' : (res.status >= 500 ? 'network' : 'business');
      throw err;
    }
    return { statusCode: res.status, headers: headersObj, body: parsed, raw, url: res.url };
  } catch (e) {
    if (e && e.kind) throw e;
    const err = new Error(e && e.name === 'AbortError' ? '请求超时' : ((e && e.message) || String(e)));
    err.kind = e && e.name === 'AbortError' ? 'timeout' : 'network';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveWithProvider(provider, platform, quality, musicInfo, timeoutMs = 10000) {
  const spec = provider.platforms && provider.platforms[platform];
  if (!spec) return { error: 'provider does not support platform', resolveMs: 0, url: null };
  const ids = aggregateUtil.normalizeMusicInfo(platform, musicInfo);
  const input = {
    source: platform,
    quality,
    ids,
    name: ids.name,
    singer: ids.singer,
    interval: ids.interval,
    albumName: ids.albumName,
    musicInfo,
  };
  const utils = makeNodeUtils();
  const deadline = Date.now() + (timeoutMs || 10000);
  const ctx = {
    utils,
    request: (url, options) => {
      const remain = deadline - Date.now();
      if (remain <= 0) return Promise.reject(Object.assign(new Error('请求超时'), { kind: 'timeout' }));
      const opts = Object.assign({}, options || {});
      opts.timeout = Math.min(Number(opts.timeout) > 0 ? Number(opts.timeout) : remain, remain);
      return providerHttpRequest(url, opts);
    },
  };
  const t0 = Date.now();
  try {
    const url = await Promise.race([
      Promise.resolve().then(() => spec.resolve(ctx, input)),
      new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('harness-timeout'), { kind: 'timeout' })), timeoutMs || 10000)),
    ]);
    return { url, resolveMs: Date.now() - t0, error: null };
  } catch (e) {
    return { url: null, resolveMs: Date.now() - t0, error: e && e.message ? e.message : String(e) };
  }
}

export async function runProviderMode(options) {
  const { providers, songs, platforms, quality, rounds, timeoutMs = 10000, onProgress } = options;
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    for (const platform of platforms) {
      for (const musicInfo of (songs[platform] || [])) {
        for (const provider of providers) {
          const spec = provider.platforms && provider.platforms[platform];
          if (!spec || !Array.isArray(spec.qualities) || spec.qualities.indexOf(quality) < 0) continue;
          const r = await resolveWithProvider(provider, platform, quality, musicInfo, timeoutMs);
          const result = {
            mode: 'provider',
            round,
            providerId: provider.id,
            upstream: provider.upstream || provider.id,
            platform,
            quality,
            songId: musicInfo.songmid != null ? String(musicInfo.songmid) : '',
            songName: musicInfo.name || '',
            singer: musicInfo.singer || '',
            resolveMs: r.resolveMs,
            url: r.url || null,
            error: r.error || null,
            validation: null,
            attribution: null,
            crossPlatform: false,
            requests: [],
          };
          if (r.url) {
            result.validation = await validateUrl(r.url, musicInfo, quality);
            result.attribution = { endpoint: provider.id, matchedBy: 'provider-direct', ms: r.resolveMs };
            result.crossPlatform = !!(result.validation.ok && result.validation.urlPlatform && result.validation.urlPlatform !== platform);
          }
          results.push(result);
          if (onProgress) onProgress(result);
        }
      }
    }
  }
  return results;
}

export function summarizeResults(results, meta) {
  const platforms = meta.platforms || SUPPORTED_PLATFORMS;
  const sourceMap = {};
  const providerMap = {};
  const crossMap = {};
  for (const r of results) {
    const platform = r.platform || '';
    const ok = !!(r.validation && r.validation.ok);
    const cross = !!(ok && r.crossPlatform);
    if (r.mode === 'script') {
      const src = r.source || '(unknown)';
      if (!sourceMap[src]) sourceMap[src] = { overall: { total: 0, ok: 0, cross: 0, bad: 0, fail: 0 }, platforms: {} };
      const srcEntry = sourceMap[src];
      if (!srcEntry.platforms[platform]) srcEntry.platforms[platform] = { total: 0, ok: 0, cross: 0, bad: 0, fail: 0 };
      const bucket = srcEntry.platforms[platform];
      for (const target of [srcEntry.overall, bucket]) {
        target.total += 1;
        if (ok) {
          target.ok += 1;
          if (cross) target.cross += 1;
        } else if (r.error) {
          target.fail += 1;
        } else {
          target.bad += 1;
        }
      }
    }
    if (!providerMap[platform]) providerMap[platform] = {};
    const map = providerMap[platform];
    if (!crossMap[platform]) crossMap[platform] = {};
    if (r.mode === 'provider') {
      const id = r.providerId || (r.attribution && r.attribution.endpoint) || '(unknown)';
      if (cross) {
        crossMap[platform][id] = (crossMap[platform][id] || 0) + 1;
        continue;
      }
      if (!map[id]) map[id] = { id, valid: 0, bad: 0, failed: 0, attempts: 0, reqErrors: 0, msSum: 0, sources: new Set() };
      const entry = map[id];
      entry.attempts += 1;
      if (ok) {
        entry.valid += 1;
        entry.msSum += r.resolveMs || 0;
      } else if (r.error) {
        entry.failed += 1;
        entry.reqErrors += 1;
      } else {
        entry.bad += 1;
      }
    } else if (r.mode === 'script' && r.attribution && r.attribution.endpoint) {
      const id = r.attribution.endpoint;
      if (cross) {
        crossMap[platform][id] = (crossMap[platform][id] || 0) + 1;
        continue;
      }
      if (!map[id]) map[id] = { id, valid: 0, bad: 0, failed: 0, attempts: 0, reqErrors: 0, msSum: 0, sources: new Set() };
      const entry = map[id];
      entry.sources.add(r.source || '');
      if (ok) {
        entry.valid += 1;
        entry.msSum += (r.attribution && r.attribution.ms) || 0;
      } else {
        entry.bad += 1;
      }
      // attempts/reqErrors from request traces
      const seen = new Set();
      for (const q of (r.requests || [])) {
        if (!q.endpoint || q.method === 'HEAD') continue;
        if (!map[q.endpoint]) map[q.endpoint] = { id: q.endpoint, valid: 0, bad: 0, failed: 0, attempts: 0, reqErrors: 0, msSum: 0, sources: new Set() };
        const e2 = map[q.endpoint];
        e2.sources.add(r.source || '');
        if (!seen.has(q.endpoint)) { e2.attempts += 1; seen.add(q.endpoint); }
        if (q.error || (q.status != null && q.status >= 400)) e2.reqErrors += 1;
      }
    }
  }
  const providerSummary = {};
  for (const platform of Object.keys(providerMap)) {
    const list = Object.values(providerMap[platform]).map((entry) => ({
      id: entry.id,
      valid: entry.valid,
      bad: entry.bad,
      failed: entry.failed,
      attempts: entry.attempts,
      reqErrors: entry.reqErrors,
      avgMs: entry.valid > 0 ? Math.round(entry.msSum / entry.valid) : 0,
      sources: entry.sources ? [...entry.sources].filter(Boolean) : [],
    }));
    list.sort((a, b) => b.valid - a.valid || a.failed - b.failed || a.bad - b.bad || a.avgMs - b.avgMs);
    providerSummary[platform] = list;
  }
  const crossSummary = {};
  for (const platform of Object.keys(crossMap)) {
    crossSummary[platform] = Object.entries(crossMap[platform])
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count);
  }
  return {
    meta,
    results,
    summary: {
      sources: sourceMap,
      providers: providerSummary,
      crossPlatform: crossSummary,
    },
  };
}

export function formatSummary(report) {
  const lines = [];
  const meta = report.meta;
  lines.push(`mode=${meta.mode} quality=${meta.quality} rounds=${meta.rounds} platforms=${meta.platforms.join(',')}`);
  lines.push(`startedAt=${meta.startedAt} finishedAt=${meta.finishedAt}`);
  lines.push('');
  if (meta.mode === 'script') {
    lines.push('== Source x Platform ==');
    for (const [source, data] of Object.entries(report.summary.sources)) {
      const parts = [];
      for (const platform of meta.platforms) {
        const p = data.platforms[platform];
        if (!p) continue;
        parts.push(`${platform}:${p.ok}/${p.total}${p.cross ? '~' + p.cross : ''}${p.bad ? 'x' + p.bad : ''}`);
      }
      lines.push(`${source.padEnd(16)} ${parts.join('  ')}`);
    }
    lines.push('');
  }
  for (const platform of meta.platforms) {
    const providers = report.summary.providers[platform] || [];
    if (!providers.length) continue;
    lines.push(`== [${platform}] Provider 榜 ==`);
    lines.push('  valid bad fail attempts reqErr avgMs  id');
    for (const p of providers) {
      lines.push(`  ${String(p.valid).padEnd(5)} ${String(p.bad).padEnd(3)} ${String(p.failed).padEnd(4)} ${String(p.attempts).padEnd(8)} ${String(p.reqErrors).padEnd(6)} ${String(p.avgMs).padEnd(5)}  ${p.id}`);
    }
    const cross = report.summary.crossPlatform[platform] || [];
    if (cross.length) {
      lines.push('  -- 跨平台同曲兜底 --');
      for (const c of cross) lines.push(`    cross=${c.count}  ${c.id}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function normalizeSongsPayload(payload) {
  const songs = payload && payload.songs ? payload.songs : payload;
  if (!songs || typeof songs !== 'object') throw new Error('歌曲清单格式非法');
  return songs;
}

export function loadFixturesOrSongs(filePath) {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (data && Array.isArray(data.scripts) && data.songs) {
    return { scripts: data.scripts, songs: data.songs, lxDataDir: data.lxDataDir || null };
  }
  return { scripts: [], songs: normalizeSongsPayload(data), lxDataDir: null };
}

export function defaultOutPath(quality, mode) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', `lx-playback-probe-${mode}-${quality}-${stamp}.json`);
}

export { SUPPORTED_PLATFORMS };
