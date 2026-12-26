#!/usr/bin/env python3
"""只读提取本机洛雪桌面数据，生成播控探测夹具。

- 读取 `user_api.json` 中已安装自定义源脚本（支持 `gz_` 前缀 Base64+zlib 解码）；
- 以只读方式读取 `lx.data.db` 并按 `toOldMusicInfo` 语义转换旧版扁平 musicInfo；
- 支持 `--songs` 外部歌曲清单，不要求本机数据库存在；
- 不修改任何洛雪配置文件、`user_api.json` 或数据库。
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sqlite3
import sys
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PLATFORMS = ['wy', 'tx', 'kw', 'kg', 'mg']


def default_lx_data_candidates() -> list[Path]:
    """按操作系统常见路径返回洛雪 LxDatas 候选目录。"""
    candidates: list[Path] = []
    env_dir = os.environ.get('LX_DATA_DIR')
    if env_dir:
        candidates.append(Path(env_dir))
    appdata = os.environ.get('APPDATA')
    if appdata:
        candidates.append(Path(appdata) / 'lx-music-desktop' / 'LxDatas')
    home = Path.home()
    candidates.append(home / '.config' / 'lx-music-desktop' / 'LxDatas')
    candidates.append(home / 'Library' / 'Application Support' / 'lx-music-desktop' / 'LxDatas')
    return candidates


def locate_lx_data(explicit: str | None = None) -> Path:
    """定位洛雪 LxDatas 目录；显式路径必须存在。"""
    if explicit:
        path = Path(explicit)
        if not path.exists():
            raise FileNotFoundError(f'指定的洛雪数据目录不存在: {path}')
        return path
    for candidate in default_lx_data_candidates():
        if candidate.exists():
            return candidate
    raise FileNotFoundError('未找到洛雪桌面数据目录，请使用 --lx-data 指定 LxDatas 路径')


def decode_script(raw: Any) -> str:
    """解码 user_api.json 中的脚本内容（gz_ 为 Base64+zlib）。"""
    if not isinstance(raw, str):
        return ''
    if raw.startswith('gz_'):
        data = base64.b64decode(raw[3:].encode('ascii'))
        return zlib.decompress(data).decode('utf-8', errors='replace')
    return raw


def load_installed_scripts(lx_data_dir: Path) -> list[dict[str, Any]]:
    """只读读取本机已安装的自定义源脚本。"""
    user_api = lx_data_dir / 'user_api.json'
    if not user_api.is_file():
        return []
    with user_api.open('r', encoding='utf-8') as fh:
        payload = json.load(fh)
    apis = payload.get('userApis') if isinstance(payload, dict) else payload
    if not isinstance(apis, list):
        return []
    scripts: list[dict[str, Any]] = []
    for item in apis:
        if not isinstance(item, dict):
            continue
        scripts.append({
            'id': str(item.get('id') or ''),
            'name': str(item.get('name') or ''),
            'version': str(item.get('version') or ''),
            'author': str(item.get('author') or ''),
            'homepage': str(item.get('homepage') or ''),
            'script': decode_script(item.get('script')),
        })
    return scripts


def _meta_dict(raw_meta: Any) -> dict[str, Any]:
    if isinstance(raw_meta, dict):
        return raw_meta
    if isinstance(raw_meta, str):
        try:
            parsed = json.loads(raw_meta)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def to_old_music_info(row: dict[str, Any] | sqlite3.Row) -> dict[str, Any]:
    """按洛雪桌面 toOldMusicInfo 语义转换歌曲记录为旧版扁平 musicInfo。"""
    item = dict(row)
    source = str(item.get('source') or '')
    meta = _meta_dict(item.get('meta'))
    info: dict[str, Any] = {
        'name': item.get('name') or '',
        'singer': item.get('singer') or '',
        'source': source,
        'songmid': meta.get('songId'),
        'interval': item.get('interval') or '',
        'albumName': meta.get('albumName') or '',
        'img': meta.get('picUrl') or '',
        'typeUrl': {},
        'albumId': meta.get('albumId') or '',
        'types': meta.get('qualitys') or [],
        '_types': meta.get('_qualitys') or {},
    }
    if source == 'kg':
        info['hash'] = meta.get('hash')
        info['albumAudioId'] = meta.get('albumAudioId')
    elif source == 'tx':
        info['strMediaMid'] = meta.get('strMediaMid')
        info['albumMid'] = meta.get('albumMid')
        info['songId'] = meta.get('id')
    elif source == 'mg':
        info['copyrightId'] = meta.get('copyrightId')
        info['lrcUrl'] = meta.get('lrcUrl')
        info['mrcUrl'] = meta.get('mrcUrl')
        info['trcUrl'] = meta.get('trcUrl')
    return info


def _quality_types(info: dict[str, Any]) -> list[str]:
    return [str(q.get('type')) for q in (info.get('types') or []) if isinstance(q, dict)]


def select_songs_from_db(db_path: Path, songs_per_platform: int, platforms: list[str]) -> dict[str, list[dict[str, Any]]]:
    """只读查询 lx.data.db，按平台挑选适合播控探测的代表歌曲。"""
    if not db_path.is_file():
        raise FileNotFoundError(f'未找到洛雪数据库: {db_path}')
    uri = f'file:{db_path.as_posix()}?mode=ro'
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    result: dict[str, list[dict[str, Any]]] = {}
    try:
        for platform in platforms:
            rows = conn.execute(
                'SELECT id, name, singer, source, interval, meta FROM my_list_music_info '
                'WHERE source = ? ORDER BY rowid',
                (platform,),
            ).fetchall()
            preferred: list[dict[str, Any]] = []
            fallback: list[dict[str, Any]] = []
            for row in rows:
                info = to_old_music_info(row)
                types = set(_quality_types(info))
                if '320k' not in types:
                    continue
                if 'flac' in types:
                    preferred.append(info)
                else:
                    fallback.append(info)
            picked = preferred[:songs_per_platform]
            if len(picked) < songs_per_platform:
                picked.extend(fallback[:songs_per_platform - len(picked)])
            result[platform] = picked
    finally:
        conn.close()
    return result


def normalize_external_songs(payload: Any) -> dict[str, list[dict[str, Any]]]:
    """规范化外部歌曲清单，支持 fixture 对象、平台映射或带 source 的列表。"""
    if isinstance(payload, dict) and isinstance(payload.get('songs'), dict):
        payload = payload['songs']
    result: dict[str, list[dict[str, Any]]] = {}
    if isinstance(payload, dict):
        for platform in PLATFORMS:
            items = payload.get(platform)
            if isinstance(items, list):
                result[platform] = [dict(i) for i in items if isinstance(i, dict)]
        return result
    if isinstance(payload, list):
        for item in payload:
            if not isinstance(item, dict):
                continue
            platform = str(item.get('source') or '')
            if platform not in PLATFORMS:
                continue
            result.setdefault(platform, []).append(dict(item))
        return result
    raise ValueError('外部歌曲清单格式非法：应为平台映射对象或带 source 的数组')


def build_fixture(
    lx_data_dir: Path | None,
    songs_per_platform: int = 2,
    platforms: list[str] | None = None,
    external_songs: Any = None,
) -> dict[str, Any]:
    """组装探测夹具对象；不修改洛雪数据目录。"""
    selected_platforms = [p for p in (platforms or PLATFORMS) if p in PLATFORMS]
    scripts: list[dict[str, Any]] = []
    if lx_data_dir is not None:
        scripts = load_installed_scripts(lx_data_dir)
    if external_songs is not None:
        songs = normalize_external_songs(external_songs)
    else:
        if lx_data_dir is None:
            raise FileNotFoundError('读取本机歌曲需要洛雪数据目录，或通过 --songs 提供外部歌曲清单')
        songs = select_songs_from_db(lx_data_dir / 'lx.data.db', songs_per_platform, selected_platforms)
    return {
        'extractedAt': datetime.now(timezone.utc).isoformat(),
        'lxDataDir': str(lx_data_dir) if lx_data_dir is not None else None,
        'scripts': scripts,
        'songs': songs,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description='只读提取本机洛雪桌面数据，生成播控探测夹具 JSON',
    )
    parser.add_argument('--lx-data', help='洛雪 LxDatas 目录（默认自动定位常见路径）')
    parser.add_argument('--songs', help='外部歌曲清单 JSON（跳过本地数据库选歌）')
    parser.add_argument('--out', help='输出夹具 JSON 路径（省略时输出到标准输出）')
    parser.add_argument('--songs-per-platform', type=int, default=2, help='每平台挑选歌曲数量（默认 2）')
    parser.add_argument('--platforms', default=','.join(PLATFORMS), help='逗号分隔的平台列表')
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    platforms = [p.strip() for p in args.platforms.split(',') if p.strip()]
    external = None
    if args.songs:
        external = json.loads(Path(args.songs).read_text(encoding='utf-8'))
    lx_data_dir: Path | None = None
    try:
        lx_data_dir = locate_lx_data(args.lx_data)
    except FileNotFoundError:
        if external is None:
            raise
    fixture = build_fixture(
        lx_data_dir=lx_data_dir,
        songs_per_platform=max(1, args.songs_per_platform),
        platforms=platforms,
        external_songs=external,
    )
    text = json.dumps(fixture, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding='utf-8')
        print(f'fixture written: {out_path}')
    else:
        print(text)
    return 0


if __name__ == '__main__':
    sys.exit(main())
