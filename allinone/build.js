#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const root = __dirname;
const srcDir = path.join(root, 'src');
const sourceMeta = JSON.parse(fs.readFileSync(path.join(root, 'source.json'), 'utf8'));

function normalizeVersion(raw) {
  const v = String(raw || '').trim();
  if (!v) throw new Error('source.json 缺少 version');
  return v.replace(/^v/i, '');
}

function collectModuleFiles(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectModuleFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
}

function moduleIdFor(file) {
  return path.relative(srcDir, file).split(path.sep).join('/').replace(/\.js$/, '');
}

function resolveRequire(fromId, request, knownIds) {
  if (!request.startsWith('.')) throw new Error(`不支持的模块引用: ${request} (${fromId})`);
  const baseDir = path.posix.dirname(fromId);
  const base = path.posix.normalize(path.posix.join(baseDir, request));
  const candidates = [base, base + '.js', base + '/index.js'];
  for (const candidate of candidates) {
    const id = candidate.replace(/\.js$/, '');
    if (knownIds.has(id)) return id;
  }
  throw new Error(`无法解析模块引用: ${request} (${fromId})`);
}

function transformRequires(source, fromId, knownIds) {
  return source.replace(/require\(\s*['"]([^'"]+)['"]\s*\)/g, function (_, request) {
    const resolved = resolveRequire(fromId, request, knownIds);
    return `__load(${JSON.stringify(resolved)})`;
  });
}

function build() {
  const version = normalizeVersion(sourceMeta.version);
  const descriptionLines = String(sourceMeta.description || '')
    .replace(/\*\//g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const headerLines = [
    '/*!',
    ' * @name ' + String(sourceMeta.name || '').replace(/\*\//g, ''),
    ' * @description ' + (descriptionLines[0] || ''),
  ];
  for (const line of descriptionLines.slice(1)) headerLines.push(' * ' + line);
  headerLines.push(
    ' * @version v' + version,
    ' * @author ' + String(sourceMeta.author || '').replace(/\*\//g, ''),
  );
  if (sourceMeta.homepage) headerLines.push(' * @homepage ' + String(sourceMeta.homepage).replace(/\*\//g, ''));
  headerLines.push(' * @preserve');
  headerLines.push(' */');

  const files = [];
  collectModuleFiles(srcDir, files);
  const ids = new Map();
  for (const file of files) ids.set(moduleIdFor(file), file);
  if (!ids.has('entry')) throw new Error('缺少 src/entry.js');

  const chunks = [];
  chunks.push(headerLines.join('\n'));
  chunks.push('(function () {');
  chunks.push("  'use strict';");
  chunks.push('  var __modules = {};');
  chunks.push('  var __cache = {};');
  chunks.push('  function __load(id) {');
  chunks.push('    if (__cache[id]) return __cache[id].exports;');
  chunks.push('    var module = { exports: {} };');
  chunks.push('    __cache[id] = module;');
  chunks.push('    var fn = __modules[id];');
  chunks.push("    if (typeof fn !== 'function') throw new Error('模块不存在: ' + id);");
  chunks.push('    fn(module, module.exports);');
  chunks.push('    return module.exports;');
  chunks.push('  }');

  for (const [id, file] of ids) {
    const source = fs.readFileSync(file, 'utf8');
    const transformed = transformRequires(source, id, ids);
    chunks.push('  __modules[' + JSON.stringify(id) + '] = function (module, exports) {');
    chunks.push(transformed);
    chunks.push('  };');
  }
  chunks.push("  __load('entry');");
  chunks.push('})();');
  chunks.push('');

  const output = chunks.join('\n');
  if (/\brequire\s*\(/.test(output)) throw new Error('生成脚本仍包含 require 调用');
  if (/^\s*import\s/m.test(output)) throw new Error('生成脚本仍包含 import 语句');
  for (const required of ['@name', '@description', '@version', '@author', '@preserve']) {
    if (output.indexOf(required) < 0) throw new Error('生成脚本缺少头部字段 ' + required);
  }

  const outFile = path.join(root, version + '.js');
  fs.writeFileSync(outFile, output, 'utf8');
  console.log(`built ${path.relative(process.cwd(), outFile)} (${Buffer.byteLength(output, 'utf8')} bytes)`);
  return outFile;
}

if (require.main === module) build();

module.exports = { build, normalizeVersion };
