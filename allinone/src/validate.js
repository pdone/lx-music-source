'use strict';

var constants = require('./constants');
var http = require('./http');
var util = require('./util');

function isAudioContentType(value) {
  var ct = String(value || '').toLowerCase();
  if (!ct) return false;
  if (/html|json|xml|text\//.test(ct)) return false;
  return /^(audio\/|application\/ogg|application\/octet-stream|binary\/octet-stream|video\/)/.test(ct);
}

function totalBytesFrom(headers, statusCode) {
  var range = util.getHeader(headers, 'content-range');
  if (range) {
    var m = /bytes\s+[^/]+\/(\d+)/i.exec(range);
    if (m) return Number(m[1]) || 0;
  }
  if (statusCode === 200 || statusCode === 206) {
    var len = Number(util.getHeader(headers, 'content-length')) || 0;
    if (len > 0) return len;
  }
  return 0;
}

function bodyLooksLikeHtml(resp) {
  var sample = '';
  if (typeof resp.raw === 'string') sample = resp.raw.slice(0, 128);
  else if (typeof resp.body === 'string') sample = resp.body.slice(0, 128);
  return /^\s*(<!doctype|<html|<head|<\?xml|<script)/i.test(sample);
}

function createValidator(lxRequest, config) {
  var cfg = Object.assign({}, constants.DEFAULTS, config || {});

  async function validateUrl(url, info, quality, abortSink) {
    var originalUrl = String(url || '').trim();
    var result = {
      ok: false,
      kind: 'media',
      error: '',
      url: '',
      finalUrl: '',
      statusCode: 0,
      contentType: '',
      totalBytes: 0,
      bitrateKbps: 0,
      method: ''
    };
    if (!/^https?:\/\//i.test(originalUrl) || originalUrl.length > 2048) {
      result.error = '播放链接格式无效';
      return result;
    }
    var duration = util.parseDuration(info || {});
    var minKbps = constants.QUALITY_MIN_KBPS[quality] || constants.QUALITY_MIN_KBPS['128k'];
    var headersBase = { 'User-Agent': constants.USER_AGENT };
    try {
      var headResp = null;
      var rangeResp = null;
      var method = 'HEAD';
      try {
        headResp = await http.requestFollow(lxRequest, originalUrl, {
          method: 'HEAD',
          headers: headersBase,
          timeout: cfg.validateHeadTimeoutMs
        }, 3, abortSink);
      } catch (e) {
        if (e && e.kind === 'timeout') throw e;
        headResp = null;
      }
      var headStatus = headResp ? headResp.statusCode : 0;
      var headType = headResp ? util.getHeader(headResp.headers, 'content-type') : '';
      var headUsable = !!(headResp && (headStatus === 200 || headStatus === 206) && isAudioContentType(headType));
      if (headUsable && headResp.bytes > 0 && !bodyLooksLikeHtml(headResp)) {
        // HEAD 不应有 body，若内容疑似 HTML 则继续走 Range GET 复核
        headUsable = false;
      }
      if (!headUsable) {
        var retryOnStatus = headStatus === 0 || headStatus === 400 || headStatus === 403 || headStatus === 405 || headStatus === 501;
        if (!retryOnStatus && headResp) {
          throw util.makeError('音频链接不可用（状态 ' + headStatus + '）', 'media');
        }
        method = 'GET-Range';
        rangeResp = await http.requestFollow(lxRequest, originalUrl, {
          method: 'GET',
          headers: Object.assign({ Range: 'bytes=0-2047' }, headersBase),
          timeout: cfg.validateRangeTimeoutMs
        }, 3, abortSink);
        if (!(rangeResp.statusCode === 200 || rangeResp.statusCode === 206)) {
          throw util.makeError('音频链接不可用（状态 ' + rangeResp.statusCode + '）', 'media');
        }
        var rangeType = util.getHeader(rangeResp.headers, 'content-type');
        if (!isAudioContentType(rangeType)) {
          throw util.makeError('返回的不是音频内容', 'media');
        }
        if (bodyLooksLikeHtml(rangeResp)) {
          throw util.makeError('返回的是网页内容', 'media');
        }
        var rangeBytes = typeof rangeResp.bytes === 'number' && rangeResp.bytes > 0
          ? rangeResp.bytes
          : (typeof rangeResp.raw === 'string' ? rangeResp.raw.length : 0);
        if (rangeBytes <= 0) {
          throw util.makeError('音频响应为空', 'media');
        }
        var totalRange = totalBytesFrom(rangeResp.headers, rangeResp.statusCode);
        var bitrateRange = duration > 0 && totalRange > 0 ? (totalRange * 8) / duration / 1000 : 0;
        if (duration > 0 && totalRange > 0 && bitrateRange < minKbps) {
          throw util.makeError('音频时长或码率明显低于请求音质', 'media');
        }
        if (totalRange > 0 && totalRange < 64 * 1024 && duration > 15) {
          throw util.makeError('音频文件过短，疑似试听片段', 'media');
        }
        result.ok = true;
        result.kind = '';
        result.method = method;
        result.statusCode = rangeResp.statusCode;
        result.contentType = rangeType;
        result.totalBytes = totalRange;
        result.bitrateKbps = bitrateRange;
        result.finalUrl = rangeResp.url || originalUrl;
        result.url = result.finalUrl.length <= 2048 ? result.finalUrl : originalUrl;
        return result;
      }
      var totalBytes = totalBytesFrom(headResp.headers, headStatus);
      var bitrate = duration > 0 && totalBytes > 0 ? (totalBytes * 8) / duration / 1000 : 0;
      if (duration > 0 && totalBytes > 0 && bitrate < minKbps) {
        throw util.makeError('音频时长或码率明显低于请求音质', 'media');
      }
      if (totalBytes > 0 && totalBytes < 64 * 1024 && duration > 15) {
        throw util.makeError('音频文件过短，疑似试听片段', 'media');
      }
      result.ok = true;
      result.kind = '';
      result.method = 'HEAD';
      result.statusCode = headStatus;
      result.contentType = headType;
      result.totalBytes = totalBytes;
      result.bitrateKbps = bitrate;
      result.finalUrl = headResp.url || originalUrl;
      result.url = result.finalUrl.length <= 2048 ? result.finalUrl : originalUrl;
      return result;
    } catch (e) {
      result.ok = false;
      result.kind = (e && e.kind) || 'media';
      result.error = util.redactText((e && e.message) || '链接校验失败', []);
      return result;
    }
  }

  return { validateUrl: validateUrl };
}

module.exports = {
  createValidator: createValidator,
  isAudioContentType: isAudioContentType,
  totalBytesFrom: totalBytesFrom,
  bodyLooksLikeHtml: bodyLooksLikeHtml
};
