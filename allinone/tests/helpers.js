'use strict';

const http = require('http');
const nodeCrypto = require('crypto');
const nodeZlib = require('zlib');

function createMockUtils() {
  return {
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        let useMode = mode;
        let useIv = iv;
        if (/ecb/i.test(mode)) {
          useMode = 'aes-128-ecb';
          useIv = null;
        }
        const cipher = nodeCrypto.createCipheriv(useMode, key, useIv);
        return Buffer.concat([cipher.update(buffer), cipher.final()]);
      },
      rsaEncrypt(buffer, key) {
        buffer = Buffer.concat([Buffer.alloc(128 - buffer.length), buffer]);
        return nodeCrypto.publicEncrypt({ key, padding: nodeCrypto.constants.RSA_NO_PADDING }, buffer);
      },
      randomBytes(size) { return nodeCrypto.randomBytes(size); },
      md5(str) { return nodeCrypto.createHash('md5').update(str).digest('hex'); }
    },
    buffer: {
      from(...args) { return Buffer.from(...args); },
      bufToString(buf, format) { return Buffer.from(buf, 'binary').toString(format); }
    },
    zlib: {
      inflate(buf) { return new Promise((resolve, reject) => nodeZlib.inflate(buf, (err, data) => err ? reject(new Error(err.message)) : resolve(data))); },
      deflate(data) { return new Promise((resolve, reject) => nodeZlib.deflate(data, (err, buf) => err ? reject(new Error(err.message)) : resolve(buf))); }
    }
  };
}

function createMockLx(handler) {
  const events = { requestHandler: null, inited: null, updateAlert: null };
  const requests = [];
  function request(url, options, callback) {
    const rec = { url: String(url), options: options || {}, aborted: false };
    requests.push(rec);
    let settled = false;
    const controller = new AbortController();
    const done = (err, resp, body) => {
      if (settled) return;
      settled = true;
      callback.call(null, err || null, resp || null, body !== undefined ? body : (resp ? resp.body : null));
    };
    (async () => {
      try {
        let result = null;
        if (handler) result = await handler(url, options || {});
        if (rec.aborted) throw new Error('aborted');
        if (result) {
          const raw = typeof result.raw === 'string'
            ? result.raw
            : (result.body !== undefined ? (typeof result.body === 'string' ? result.body : JSON.stringify(result.body)) : '');
          let parsed = result.body;
          if (parsed === undefined) {
            parsed = raw;
            try { parsed = JSON.parse(raw); } catch (e) {}
          }
          const headers = {};
          Object.keys(result.headers || {}).forEach((k) => { headers[k.toLowerCase()] = result.headers[k]; });
          done(null, {
            statusCode: result.statusCode || 200,
            statusMessage: result.statusMessage || '',
            headers,
            bytes: typeof result.bytes === 'number' ? result.bytes : raw.length,
            raw,
            body: parsed
          }, parsed);
          return;
        }
        if (!/^http:\/\/127\.0\.0\.1(?::\d+)?\//.test(String(url))) {
          throw new Error('mock lx refuses external url');
        }
        const timeout = Number(options && options.timeout) > 0 ? Number(options.timeout) : 10000;
        const timer = setTimeout(() => controller.abort(new Error('timeout')), timeout);
        const res = await fetch(String(url), {
          method: String((options && options.method) || 'GET').toUpperCase(),
          headers: (options && options.headers) || {},
          body: options && options.body !== undefined ? options.body : undefined,
          redirect: 'manual',
          signal: controller.signal
        });
        const buf = Buffer.from(await res.arrayBuffer());
        clearTimeout(timer);
        const raw = buf.toString('utf8');
        let body = raw;
        try { body = JSON.parse(raw); } catch (e) {}
        const headers = {};
        res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
        done(null, { statusCode: res.status, statusMessage: res.statusText, headers, bytes: buf.length, raw, body }, body);
      } catch (e) {
        const msg = e && e.name === 'AbortError' ? 'request timeout' : ((e && e.message) || String(e));
        done(new Error(msg));
      }
    })();
    return () => { rec.aborted = true; try { controller.abort(); } catch (e) {} };
  }
  const lx = {
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    request,
    on(eventName, fn) {
      if (eventName === lx.EVENT_NAMES.request) {
        events.requestHandler = fn;
        return Promise.resolve();
      }
      return Promise.reject(new Error('不支持的事件'));
    },
    send(eventName, data) {
      if (eventName === lx.EVENT_NAMES.inited) events.inited = data;
      else if (eventName === lx.EVENT_NAMES.updateAlert) events.updateAlert = data;
      else return Promise.reject(new Error('不支持的事件'));
      return Promise.resolve();
    },
    utils: createMockUtils(),
    currentScriptInfo: { name: '仓库音源整合', version: 'v1.0.0', rawScript: '' },
    version: '2.0.0',
    env: 'desktop'
  };
  return { lx, events, requests };
}

async function startTestServer() {
  const requests = [];
  const state = { okFails: false };
  const audioBytes = Buffer.alloc(2048, 0x49);
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ok.mp3') {
      if (state.okFails) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('error');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': '24000000' });
        res.end();
      } else {
        res.writeHead(206, {
          'content-type': 'audio/mpeg',
          'content-range': 'bytes 0-2047/24000000',
          'content-length': String(audioBytes.length)
        });
        res.end(audioBytes);
      }
      return;
    }
    if (pathname === '/head405') {
      if (req.method === 'HEAD') {
        res.writeHead(405, { 'allow': 'GET' });
        res.end();
      } else {
        res.writeHead(206, {
          'content-type': 'audio/mpeg',
          'content-range': 'bytes 0-2047/24000000',
          'content-length': String(audioBytes.length)
        });
        res.end(audioBytes);
      }
      return;
    }
    if (pathname === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>error</body></html>');
      return;
    }
    if (pathname === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"code":404,"msg":"not found"}');
      return;
    }
    if (pathname === '/short.mp3') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': '100000' });
        res.end();
      } else {
        res.writeHead(206, {
          'content-type': 'audio/mpeg',
          'content-range': 'bytes 0-2047/100000',
          'content-length': String(audioBytes.length)
        });
        res.end(audioBytes);
      }
      return;
    }
    if (pathname === '/redirect') {
      res.writeHead(302, { location: '/ok.mp3' });
      res.end();
      return;
    }
    if (pathname === '/slow') {
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    state,
    audioBytes,
    close: () => new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}

function oldMusicInfo(platform) {
  const base = {
    wy: {
      name: '痛快', singer: 'Aioz、董唧唧', source: 'wy', songmid: 1426233208, interval: '04:06',
      albumName: '痛快', img: '', typeUrl: {}, albumId: 86004148,
      types: [{ type: '128k' }, { type: '320k' }, { type: 'flac' }],
      _types: { '128k': {}, '320k': {}, flac: {} }
    },
    tx: {
      name: '杀破狼', singer: '哥哥妹妹', source: 'tx', songmid: '001XD6Lp4RjKKq', interval: '04:40',
      albumName: '遇见未来', img: '', typeUrl: {}, albumId: '004dO2Uu3jEveF',
      strMediaMid: '0010nqwg1G03xP', albumMid: '004dO2Uu3jEveF', songId: 102376326,
      types: [{ type: '128k' }, { type: '320k' }, { type: 'flac' }],
      _types: { '128k': {}, '320k': {}, flac: {} }
    },
    kw: {
      name: '阿司匹林', singer: '王以太', source: 'kw', songmid: '80081791', interval: '03:22',
      albumName: '演.说.家 (Explicit)', img: '', typeUrl: {}, albumId: '10931105',
      types: [{ type: '128k' }, { type: '320k' }, { type: 'flac' }],
      _types: { '128k': {}, '320k': {}, flac: {} }
    },
    kg: {
      name: '夜的第七章', singer: '周杰伦、潘儿', source: 'kg', songmid: 2539711, interval: '03:48',
      albumName: '依然范特西', img: '', typeUrl: {}, albumId: '965291',
      hash: '337D5E77AA94AEFC88BD1D67544FA0B9', albumAudioId: '64473815',
      types: [{ type: '128k' }, { type: '320k' }, { type: 'flac' }],
      _types: {
        '128k': { hash: '337D5E77AA94AEFC88BD1D67544FA0B9' },
        '320k': { hash: '2728418FB6460B846947E29416D23BFA' },
        flac: { hash: 'E71E89437A320694A48D8F9C5D6F8577' }
      }
    },
    mg: {
      name: '我无所谓', singer: '许嵩', source: 'mg', songmid: '3799664', interval: '03:10',
      albumName: '寻雾启示', img: '', typeUrl: {}, albumId: '62502',
      copyrightId: '60084600081', lrcUrl: '', mrcUrl: '', trcUrl: '',
      types: [{ type: '128k' }, { type: '320k' }, { type: 'flac' }],
      _types: { '128k': {}, '320k': {}, flac: {} }
    }
  };
  return JSON.parse(JSON.stringify(base[platform]));
}

module.exports = {
  createMockUtils,
  createMockLx,
  startTestServer,
  oldMusicInfo
};
