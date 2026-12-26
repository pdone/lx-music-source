#!/usr/bin/env python3
"""根据音源元数据与健康状态生成官网数据 site/data.js。

- 扫描根级 `*/latest.js` 头部 `@name` / `@version` / `@author`；
- 合并已收录音源的中英文显示名与作者展示覆盖表，未知音源回退到头部名称与目录 ID；
- 健康状态按 `--state` → 本地 `.health-state.json` → `git show origin/health-status:health-state.json` → 全 `na` 回退；
- 把根级 `*/latest.js` 同步到 `site/src/<目录>/latest.js`，供站点域名下在线导入；
- 输出确定性内容，默认 `generatedAt` 取输入文件最新修改时间（UTC），可用 `--generated-at` 或 `SOURCE_DATE_EPOCH` 覆盖。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# 兼容 Windows GBK 控制台，避免 emoji 输出导致 UnicodeEncodeError
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent
DEFAULT_OUTPUT = Path('site') / 'data.js'
DEFAULT_SOURCES_DIR = Path('site') / 'src'
HEALTH_STATE_REF = 'origin/health-status:health-state.json'

# 已收录音源的展示覆盖表；未知音源回退到 latest.js 头部信息
SOURCE_META: dict[str, dict[str, Any]] = {
    'allinone': {'zh': '仓库音源整合', 'en': 'Repository Music Source Integration', 'author': 'pdone', 'recommended': True},
    'changqing': {'zh': '长青 SVIP 音源', 'en': 'ChangQing SVIP', 'author': '元力菌'},
    'doubao': {'zh': '豆包定制', 'en': 'DouBao Custom', 'author': '豆包定制'},
    'feichangdao': {'zh': '非常刀', 'en': 'FeiChangDao', 'author': '群主要进去'},
    'fish': {'zh': 'fish_music', 'en': 'fish_music', 'author': '大鱼吃小鱼'},
    'flower': {'zh': '野花', 'en': 'Flower', 'author': '—'},
    'grass': {'zh': '野草', 'en': 'Grass', 'author': '—'},
    'helloworld': {'zh': 'HelloWorld', 'en': 'HelloWorld', 'author': 'hello world'},
    'huanyin': {'zh': '幻音音源', 'en': 'HuanYin', 'author': '竹佀'},
    'huibq': {'zh': 'Huibq', 'en': 'Huibq', 'author': 'Huibq'},
    'hyw': {'zh': 'HYW 公益版', 'en': 'HYW Community', 'author': 'Ryn'},
    'jiexiang': {'zh': '杰翔聚合音源', 'en': 'JieXiang', 'author': 'JieXiang'},
    'juhe': {'zh': '聚合 API 接口', 'en': 'Juhe API', 'author': 'lerd'},
    'qdy': {'zh': '全豆要', 'en': 'QDY', 'author': '全豆要 等'},
    'qingliang': {'zh': '轻量音源', 'en': 'QingLiang', 'author': '本地定制'},
    'suyin': {'zh': '溯音音源', 'en': 'SuYin', 'author': '竹佀'},
    'xinghai': {'zh': '星海音乐源', 'en': 'XingHai', 'author': '万去了了 / 科学大魔王'},
    'xinglan': {'zh': '星澜聚合音源', 'en': 'XingLan (StellarWave)', 'author': '星澜团队'},
    'yuningxi': {'zh': 'lx-玉宁熙-Pro', 'en': 'YuNingXi Pro', 'author': 'ynx'},
}

STATUS_MAP = {'可用': 'ok', '异常': 'warn', '失效': 'dead'}

_TAG_PATTERNS = {
    'name': re.compile(r'@name\b\s*([^\r\n*]+)'),
    'version': re.compile(r'@version\b\s*([^\r\n*]+)'),
    'author': re.compile(r'@author\b\s*([^\r\n*]+)'),
}


def parse_header(text: str) -> dict[str, str]:
    """从 latest.js 头部提取 @name / @version / @author。"""
    head = text.lstrip('\ufeff')[:8000]
    result: dict[str, str] = {}
    for key, pattern in _TAG_PATTERNS.items():
        match = pattern.search(head)
        result[key] = ' '.join(match.group(1).split()) if match else ''
    return result


def normalize_version(raw: str) -> str:
    """规范显示版本号：取首个 token，非 v 前缀的语义版本补 v，六位日期版本保持原样。"""
    value = raw.strip()
    if not value:
        return '—'
    token = value.split()[0]
    if token.lower().startswith('v'):
        return token
    if re.fullmatch(r'\d{6}', token):
        return token
    return 'v' + token


def sanitize_author(raw: str) -> str:
    """作者缺失或为链接时回退为占位符。"""
    value = ' '.join(raw.split())
    if not value or '://' in value or value.lower().startswith(('http:', 'https:')):
        return '—'
    return value


def collect_sources(root: Path) -> list[dict[str, str]]:
    """扫描根级 `*/latest.js`，生成按目录名升序的音源元数据。"""
    latest_files = sorted(root.glob('*/latest.js'), key=lambda p: p.parent.name)
    sources: list[dict[str, str]] = []
    for latest in latest_files:
        if not latest.is_file():
            continue
        source_id = latest.parent.name
        try:
            text = latest.read_text(encoding='utf-8', errors='ignore')
        except OSError:
            text = ''
        header = parse_header(text)
        meta = SOURCE_META.get(source_id, {})
        fallback_name = header.get('name') or source_id
        sources.append({
            'id': source_id,
            'zh': meta.get('zh') or fallback_name,
            'en': meta.get('en') or fallback_name,
            'ver': normalize_version(header.get('version', '')),
            'author': meta.get('author') or sanitize_author(header.get('author', '')),
            'recommended': bool(meta.get('recommended')),
        })
    return sources


def parse_state_text(raw: str) -> tuple[dict[str, str], str | None] | None:
    """解析 health-state.json；结构不符合预期时返回 None。"""
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    sources = data.get('sources')
    if not isinstance(sources, dict):
        return None
    updated_at = data.get('updated_at')
    if updated_at is not None and not isinstance(updated_at, str):
        return None
    clean = {
        key: value
        for key, value in sources.items()
        if isinstance(key, str) and isinstance(value, str)
    }
    return clean, updated_at


def load_health_state(
    root: Path,
    state_path: str | None = None,
    use_git: bool = True,
) -> tuple[dict[str, str], str | None]:
    """读取健康状态快照，失败时按优先级回退，最终返回空状态。"""
    candidates: list[Path] = []
    if state_path:
        explicit = Path(state_path)
        if not explicit.is_absolute() and not explicit.exists():
            explicit = root / explicit
        candidates.append(explicit)
    candidates.append(root / '.health-state.json')

    for candidate in candidates:
        try:
            raw = candidate.read_text(encoding='utf-8')
        except OSError:
            continue
        parsed = parse_state_text(raw)
        if parsed is not None:
            return parsed

    if use_git:
        try:
            completed = subprocess.run(
                ['git', '-C', str(root), 'show', HEALTH_STATE_REF],
                capture_output=True,
                timeout=15,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            completed = None
        if completed is not None and completed.returncode == 0:
            parsed = parse_state_text(completed.stdout.decode('utf-8', errors='replace'))
            if parsed is not None:
                return parsed

    return {}, None


def resolve_generated_at(root: Path, explicit: str | None) -> str:
    """生成确定性的 generatedAt：显式参数 → SOURCE_DATE_EPOCH → 输入文件最新修改时间。"""
    if explicit:
        return explicit
    epoch = os.environ.get('SOURCE_DATE_EPOCH')
    if epoch and epoch.isdigit():
        return datetime.fromtimestamp(int(epoch), timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    mtimes = [
        p.stat().st_mtime
        for p in root.glob('*/latest.js')
        if p.is_file()
    ]
    if not mtimes:
        return ''
    return datetime.fromtimestamp(max(mtimes), timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def build_site_data(
    root: Path,
    state_path: str | None = None,
    use_git: bool = True,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """组装官网数据对象。"""
    sources = collect_sources(root)
    state_sources, updated_at = load_health_state(root, state_path=state_path, use_git=use_git)
    for source in sources:
        source['status'] = STATUS_MAP.get(state_sources.get(source['id'], ''), 'na')
    return {
        'generatedAt': resolve_generated_at(root, generated_at),
        'statusUpdatedAt': updated_at,
        'sources': sources,
    }


def render_data_js(data: dict[str, Any]) -> str:
    """把数据渲染为可被静态页面直接加载的 data.js。"""
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    return '/* 此文件由 build_site.py 生成，请勿手工编辑 */\nwindow.LX_SITE_DATA = ' + payload + ';\n'


def write_data_js(root: Path, data: dict[str, Any], output: Path | None = None) -> Path:
    """写入 data.js 并返回输出路径。"""
    target = output if output is not None else root / DEFAULT_OUTPUT
    if not target.is_absolute():
        target = root / target
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('w', encoding='utf-8', newline='\n') as handle:
        handle.write(render_data_js(data))
    return target


def sync_site_sources(root: Path, target_dir: Path | None = None) -> list[str]:
    """把根级 `*/latest.js` 同步到 `site/src/<目录>/latest.js`，返回同步的音源 ID。"""
    target = target_dir if target_dir is not None else root / DEFAULT_SOURCES_DIR
    if not target.is_absolute():
        target = root / target
    target.mkdir(parents=True, exist_ok=True)
    synced: list[str] = []
    for latest in sorted(root.glob('*/latest.js'), key=lambda p: p.parent.name):
        if not latest.is_file():
            continue
        source_id = latest.parent.name
        payload = latest.read_bytes()
        dest = target / source_id / 'latest.js'
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.is_file() or dest.read_bytes() != payload:
            dest.write_bytes(payload)
        synced.append(source_id)
    for child in target.iterdir():
        if child.is_dir() and child.name not in synced:
            shutil.rmtree(child)
    return synced


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='生成官网数据 site/data.js')
    parser.add_argument('--root', type=Path, default=ROOT, help='仓库根目录，默认脚本所在目录')
    parser.add_argument('--state', help='健康状态 JSON 路径；默认依次尝试 .health-state.json 与 origin/health-status 分支')
    parser.add_argument('--output', type=Path, help='输出文件路径，默认 <root>/site/data.js')
    parser.add_argument('--generated-at', help='手动指定 generatedAt；默认取输入文件最新修改时间（UTC）')
    parser.add_argument('--no-git', action='store_true', help='不读取 origin/health-status 分支')
    args = parser.parse_args(argv)

    root = args.root.resolve()
    data = build_site_data(
        root,
        state_path=args.state,
        use_git=not args.no_git,
        generated_at=args.generated_at,
    )
    target = write_data_js(root, data, args.output)
    synced = sync_site_sources(root)
    snapshot = data['statusUpdatedAt'] or '未知'
    print(f'✅ 已生成 {target}（{len(data["sources"])} 个音源，快照 {snapshot}）')
    print(f'✅ 已同步 {len(synced)} 个音源脚本到 {root / DEFAULT_SOURCES_DIR}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
