"""播控探测工具回归测试：只读提取夹具 + Node mock 用例（不访问外网）。"""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXTRACTOR_PATH = ROOT / 'tools' / 'playback-probe' / 'extract_lx_data.py'


def _load_extractor():
    spec = importlib.util.spec_from_file_location('extract_lx_data', EXTRACTOR_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def _digest_tree(directory: Path) -> dict[str, str]:
    result: dict[str, str] = {}
    for file in sorted(directory.rglob('*')):
        if file.is_file():
            result[str(file.relative_to(directory))] = hashlib.sha256(file.read_bytes()).hexdigest()
    return result


def _make_lx_fixture(directory: Path) -> None:
    script_text = '/*!\n * @name 测试源\n * @version v1.0.0\n * @author tester\n */\nfunction init() { return 1 }\n'
    compressed = 'gz_' + base64.b64encode(zlib.compress(script_text.encode('utf-8'))).decode('ascii')
    user_api = {
        'userApis': [
            {
                'id': 'user_api_1',
                'name': '测试源',
                'version': 'v1.0.0',
                'author': 'tester',
                'homepage': '',
                'script': compressed,
            },
            {
                'id': 'user_api_2',
                'name': '明文源',
                'version': 'v1',
                'author': 'tester',
                'script': '/*! @name 明文源 */',
            },
        ]
    }
    (directory / 'user_api.json').write_text(json.dumps(user_api, ensure_ascii=False), encoding='utf-8')
    (directory / 'config_v2.json').write_text(json.dumps({'setting': {'common.apiSource': 'user_api_1'}}), encoding='utf-8')

    db_path = directory / 'lx.data.db'
    conn = sqlite3.connect(db_path)
    conn.execute(
        'CREATE TABLE my_list_music_info ('
        'id TEXT PRIMARY KEY, listId TEXT, name TEXT, singer TEXT, source TEXT, interval TEXT, meta TEXT)'
    )
    rows = [
        ('wy_100', 'default', '网易歌曲', '歌手A', 'wy', '04:00', {
            'songId': 100, 'albumName': '专辑A', 'picUrl': 'http://pic/a.jpg', 'albumId': 1,
            'qualitys': [{'type': '128k'}, {'type': '320k'}, {'type': 'flac'}],
            '_qualitys': {'320k': {'size': '9MB'}, 'flac': {'size': '20MB'}},
        }),
        ('tx_001ABC', 'default', 'QQ歌曲', '歌手B', 'tx', '03:30', {
            'songId': '001ABC', 'id': 12345, 'albumName': '专辑B', 'picUrl': '', 'albumId': 'alb',
            'strMediaMid': 'mediaMid', 'albumMid': 'albumMid',
            'qualitys': [{'type': '128k'}, {'type': '320k'}, {'type': 'flac'}],
            '_qualitys': {'320k': {'size': '8MB'}},
        }),
        ('kw_200', 'default', '酷我歌曲', '歌手C', 'kw', '03:20', {
            'songId': '200', 'albumName': '专辑C', 'picUrl': '', 'albumId': '2',
            'qualitys': [{'type': '320k'}, {'type': 'flac'}],
            '_qualitys': {},
        }),
        ('kg_300_HASH', 'default', '酷狗歌曲', '歌手D', 'kg', '03:40', {
            'songId': 300, 'hash': 'HASH300', 'albumAudioId': 'audio', 'albumName': '专辑D', 'picUrl': '',
            'albumId': '3', 'qualitys': [{'type': '320k'}, {'type': 'flac'}], '_qualitys': {},
        }),
        ('mg_400', 'default', '咪咕歌曲', '歌手E', 'mg', '03:10', {
            'songId': '400', 'copyrightId': '600400', 'albumName': '专辑E', 'picUrl': '',
            'albumId': '4', 'lrcUrl': 'l', 'mrcUrl': 'm', 'trcUrl': 't',
            'qualitys': [{'type': '320k'}, {'type': 'flac'}], '_qualitys': {},
        }),
        ('wy_101', 'default', '无高音质歌曲', '歌手F', 'wy', '02:00', {
            'songId': 101, 'albumName': '', 'picUrl': '', 'albumId': 1,
            'qualitys': [{'type': '128k'}], '_qualitys': {},
        }),
    ]
    conn.executemany(
        'INSERT INTO my_list_music_info (id, listId, name, singer, source, interval, meta) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [(r[0], r[1], r[2], r[3], r[4], r[5], json.dumps(r[6], ensure_ascii=False)) for r in rows],
    )
    conn.commit()
    conn.close()


class ExtractorTests(unittest.TestCase):
    def test_build_fixture_readonly_and_old_music_info(self) -> None:
        extractor = _load_extractor()
        with tempfile.TemporaryDirectory() as tmp:
            lx_dir = Path(tmp) / 'LxDatas'
            lx_dir.mkdir()
            _make_lx_fixture(lx_dir)
            before = _digest_tree(lx_dir)
            fixture = extractor.build_fixture(lx_dir, songs_per_platform=2)
            after = _digest_tree(lx_dir)
            self.assertEqual(before, after, '提取夹具不得修改洛雪数据文件')

            self.assertEqual(len(fixture['scripts']), 2)
            self.assertIn('@name 测试源', fixture['scripts'][0]['script'])
            self.assertEqual(fixture['scripts'][1]['script'], '/*! @name 明文源 */')
            self.assertEqual(fixture['lxDataDir'], str(lx_dir))

            self.assertEqual(len(fixture['songs']['wy']), 1)
            wy = fixture['songs']['wy'][0]
            self.assertEqual(wy['songmid'], 100)
            self.assertEqual(wy['typeUrl'], {})
            tx = fixture['songs']['tx'][0]
            self.assertEqual(tx['strMediaMid'], 'mediaMid')
            self.assertEqual(tx['songId'], 12345)
            kg = fixture['songs']['kg'][0]
            self.assertEqual(kg['hash'], 'HASH300')
            mg = fixture['songs']['mg'][0]
            self.assertEqual(mg['copyrightId'], '600400')
            kw = fixture['songs']['kw'][0]
            self.assertEqual(kw['songmid'], '200')

    def test_external_songs_without_lx_data(self) -> None:
        extractor = _load_extractor()
        songs = {
            'wy': [{
                'name': '外部歌曲', 'singer': '外部歌手', 'source': 'wy', 'songmid': '999',
                'interval': '03:00', 'albumName': '', 'types': [{'type': '320k'}], '_types': {},
            }]
        }
        fixture_direct = extractor.build_fixture(lx_data_dir=None, external_songs=songs)
        self.assertEqual(fixture_direct['scripts'], [])
        self.assertEqual(fixture_direct['songs']['wy'][0]['songmid'], '999')
        with tempfile.TemporaryDirectory() as tmp:
            songs_path = Path(tmp) / 'songs.json'
            songs_path.write_text(json.dumps(songs, ensure_ascii=False), encoding='utf-8')
            out_path = Path(tmp) / 'fixture.json'
            completed = subprocess.run(
                ['python', str(EXTRACTOR_PATH), '--songs', str(songs_path), '--out', str(out_path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace',
            )
            self.assertEqual(completed.returncode, 0, completed.stderr)
            fixture = json.loads(out_path.read_text(encoding='utf-8'))
            self.assertEqual(fixture['songs']['wy'][0]['songmid'], '999')


class NodeProbeTests(unittest.TestCase):
    def test_node_probe_suite(self) -> None:
        node = shutil.which('node')
        if not node:
            self.skipTest('未找到 node，跳过播控探测 Node 测试')
        test_dir = ROOT / 'tools' / 'playback-probe' / 'tests'
        files = sorted(str(p) for p in test_dir.glob('*.test.mjs'))
        self.assertTrue(files, '未找到 tools/playback-probe/tests/*.test.mjs')
        completed = subprocess.run(
            [node, '--test', *files],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=120,
        )
        if completed.returncode != 0:
            self.fail(
                'node --test 失败\nSTDOUT:\n'
                + completed.stdout[-6000:]
                + '\nSTDERR:\n'
                + completed.stderr[-6000:]
            )

    def test_probe_cli_help(self) -> None:
        node = shutil.which('node')
        if not node:
            self.skipTest('未找到 node')
        completed = subprocess.run(
            [node, str(ROOT / 'tools' / 'playback-probe' / 'probe.mjs'), '--help'],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn('--mode=provider|script', completed.stdout)
        self.assertIn('只读约束', completed.stdout)


if __name__ == '__main__':
    unittest.main()
