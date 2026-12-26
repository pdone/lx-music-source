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
