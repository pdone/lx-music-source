#!/usr/bin/env node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import {
  getAggregateProviders,
  runProviderMode,
  runScriptMode,
  summarizeResults,
  formatSummary,
  loadFixturesOrSongs,
  normalizeSongsPayload,
  defaultOutPath,
  SUPPORTED_PLATFORMS,
} from './lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const HELP = `用法: node tools/playback-probe/probe.mjs [选项]

模式:
  --mode=provider|script      provider=直接按 allinone Provider 注册表逐个探测（默认）；
                              script=按洛雪 2.12.7 宿主契约执行整脚本并归因

数据与范围:
  --fixtures <file>           使用 extract_lx_data.py 生成的夹具（含已安装脚本与歌曲）
  --songs <file>              外部歌曲清单 JSON（平台映射或 fixtures 对象）
  --lx-data <dir>             指定洛雪 LxDatas 目录；未提供夹具/歌曲时自动只读提取
  --songs-per-platform <n>    自动提取时每平台歌曲数（默认 2）
  --platforms <a,b,c>         平台列表（默认 wy,tx,kw,kg,mg）
  --sources <a,b,c>           script 模式要探测的源名：优先匹配夹具中已安装源，
                              否则读取仓库 <name>/latest.js；省略时使用夹具内全部已安装源
  --quality <q>               音质（默认 320k）
  --rounds <n>                轮次（默认 2）
  --timeout <ms>              单次解析超时（默认 10000）
  --python <cmd>              自动提取夹具时使用的 Python 命令（默认 python）
  --out <file>                结果 JSON 输出路径（默认系统临时目录，不写入仓库）
  --help                      显示帮助

只读约束:
  探测只读取本机洛雪 user_api.json、lx.data.db 与仓库脚本，不会修改洛雪配置或数据；
  结果默认写入系统临时目录，真实探测不并入每日主机探测工作流。
`;

function parseArgs(argv) {
  const args = {
    mode: 'provider',
    fixtures: '',
    songs: '',
    lxData: '',
    songsPerPlatform: 2,
    platforms: SUPPORTED_PLATFORMS.slice(),
    sources: [],
    quality: '320k',
    rounds: 2,
    timeout: 10000,
    python: 'python',
    out: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error('缺少参数值: ' + a);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--mode' || a.startsWith('--mode=')) args.mode = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--fixtures' || a.startsWith('--fixtures=')) args.fixtures = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--songs' || a.startsWith('--songs=')) args.songs = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--lx-data' || a.startsWith('--lx-data=')) args.lxData = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--songs-per-platform' || a.startsWith('--songs-per-platform=')) args.songsPerPlatform = Number(a.includes('=') ? a.split('=')[1] : next());
    else if (a === '--platforms' || a.startsWith('--platforms=')) args.platforms = (a.includes('=') ? a.split('=').slice(1).join('=') : next()).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--sources' || a.startsWith('--sources=')) args.sources = (a.includes('=') ? a.split('=').slice(1).join('=') : next()).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--quality' || a.startsWith('--quality=')) args.quality = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--rounds' || a.startsWith('--rounds=')) args.rounds = Number(a.includes('=') ? a.split('=')[1] : next());
    else if (a === '--timeout' || a.startsWith('--timeout=')) args.timeout = Number(a.includes('=') ? a.split('=')[1] : next());
    else if (a === '--python' || a.startsWith('--python=')) args.python = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else if (a === '--out' || a.startsWith('--out=')) args.out = a.includes('=') ? a.split('=').slice(1).join('=') : next();
    else throw new Error('未知参数: ' + a);
  }
  args.platforms = args.platforms.filter((p) => SUPPORTED_PLATFORMS.includes(p));
  if (!args.platforms.length) throw new Error('未提供有效平台');
  if (args.mode !== 'provider' && args.mode !== 'script') throw new Error('--mode 只支持 provider 或 script');
  if (!Number.isFinite(args.rounds) || args.rounds < 1) throw new Error('--rounds 必须为正整数');
  if (!Number.isFinite(args.timeout) || args.timeout <= 0) throw new Error('--timeout 必须为正数');
  return args;
}

function extractFixture(args) {
  const tmpOut = path.join(os.tmpdir(), `lx-probe-fixture-${Date.now()}.json`);
  const extractor = path.join(__dirname, 'extract_lx_data.py');
  const cliArgs = [extractor, '--out', tmpOut, '--songs-per-platform', String(args.songsPerPlatform || 2), '--platforms', args.platforms.join(',')];
  if (args.lxData) cliArgs.push('--lx-data', args.lxData);
  const candidates = [args.python, 'python3'].filter(Boolean);
  let last = null;
  for (const python of candidates) {
    const res = spawnSync(python, cliArgs, { cwd: REPO_ROOT, encoding: 'utf8' });
    if (res.status === 0) return tmpOut;
    last = res;
    if (res.error && res.error.code === 'ENOENT') continue;
    break;
  }
  const detail = last ? (last.stderr || last.stdout || String(last.error || '')) : '未找到 Python';
  throw new Error('自动提取洛雪夹具失败：' + detail.trim());
}

function loadScripts(args, fixtureScripts) {
  const selected = [];
  if (!args.sources.length) {
    if (fixtureScripts.length) return fixtureScripts;
    throw new Error('script 模式需要 --fixtures 提供已安装源，或通过 --sources 指定仓库/夹具源名');
  }
  for (const name of args.sources) {
    const installed = fixtureScripts.find((s) => s.name === name || s.id === name);
    if (installed) {
      selected.push(installed);
      continue;
    }
    const file = path.join(REPO_ROOT, name, 'latest.js');
    if (fs.existsSync(file)) {
      selected.push({
        id: 'repo:' + name,
        name: name,
        version: '',
        author: '',
        homepage: '',
        script: fs.readFileSync(file, 'utf8'),
      });
      continue;
    }
    throw new Error('未找到源: ' + name + '（既不在夹具中，也不存在 ' + file + '）');
  }
  return selected;
}

function formatProgress(r) {
  const ok = !!(r.validation && r.validation.ok);
  const who = r.mode === 'provider' ? r.providerId : r.source;
  let status = 'FAIL';
  if (ok) status = r.crossPlatform ? 'CROSS' : 'OK';
  else if (r.validation) status = 'BADURL';
  const detail = ok
    ? (r.attribution && r.attribution.endpoint ? r.attribution.endpoint : (r.validation.finalUrl || '').slice(0, 60))
    : (r.error || (r.validation && r.validation.error) || '');
  return [
    'R' + r.round,
    String(r.platform || '-').padEnd(2),
    String(who || '').slice(0, 18).padEnd(18),
    (r.songName || '').slice(0, 10).padEnd(10),
    status.padEnd(6),
    String(r.resolveMs == null ? '-' : r.resolveMs).padStart(6) + 'ms',
    String(detail || '').slice(0, 90),
  ].join(' ');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  let fixtureScripts = [];
  let songs = null;
  let fixturePathUsed = null;
  if (args.fixtures) {
    const loaded = loadFixturesOrSongs(args.fixtures);
    fixtureScripts = loaded.scripts || [];
    songs = loaded.songs;
    fixturePathUsed = args.fixtures;
  }
  if (args.songs) {
    const loadedSongs = loadFixturesOrSongs(args.songs);
    songs = loadedSongs.songs;
    if (!fixtureScripts.length) fixtureScripts = loadedSongs.scripts || [];
  }
  if (!songs) {
    const tmpFixture = extractFixture(args);
    const loaded = loadFixturesOrSongs(tmpFixture);
    fixtureScripts = loaded.scripts || [];
    songs = loaded.songs;
    fixturePathUsed = tmpFixture;
  }
  const songsForRun = normalizeSongsPayload({ songs });
  const missing = args.platforms.filter((p) => !Array.isArray(songsForRun[p]) || !songsForRun[p].length);
  if (missing.length) {
    console.error('警告：以下平台没有测试歌曲: ' + missing.join(','));
  }

  const startedAt = new Date().toISOString();
  let results;
  const onProgress = (r) => console.log(formatProgress(r));
  if (args.mode === 'provider') {
    const providers = getAggregateProviders();
    results = await runProviderMode({
      providers,
      songs: songsForRun,
      platforms: args.platforms,
      quality: args.quality,
      rounds: args.rounds,
      timeoutMs: args.timeout,
      onProgress,
    });
  } else {
    const scripts = loadScripts(args, fixtureScripts);
    results = await runScriptMode({
      scripts,
      songs: songsForRun,
      platforms: args.platforms,
      quality: args.quality,
      rounds: args.rounds,
      timeoutMs: args.timeout,
      onProgress,
    });
  }
  const finishedAt = new Date().toISOString();
  const meta = {
    startedAt,
    finishedAt,
    mode: args.mode,
    quality: args.quality,
    rounds: args.rounds,
    platforms: args.platforms,
    songs: Object.fromEntries(args.platforms.map((p) => [p, (songsForRun[p] || []).map((s) => ({
      songId: s.songmid != null ? String(s.songmid) : '',
      name: s.name || '',
      singer: s.singer || '',
    }))])),
    fixtures: fixturePathUsed,
    providers: args.mode === 'provider' ? getAggregateProviders().map((p) => p.id) : undefined,
  };
  const report = summarizeResults(results, meta);
  const outPath = args.out || defaultOutPath(args.quality, args.mode);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log('');
  console.log(formatSummary(report));
  console.log('saved: ' + outPath);
}

main().catch((err) => {
  console.error('ERROR: ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
