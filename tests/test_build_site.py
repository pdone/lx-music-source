"""build_site.py 的回归测试（仅标准库，不访问网络）。"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import build_site


def _write_latest(root: Path, source_id: str, content: str) -> Path:
    folder = root / source_id
    folder.mkdir(parents=True, exist_ok=True)
    latest = folder / 'latest.js'
    latest.write_text(content, encoding='utf-8')
    return latest


class HeaderTests(unittest.TestCase):
    def test_parse_header(self):
        text = """/*!
         * @name 测试音源
         * @description 说明
         * @version v1.2.3
         * @author 某作者
         */
        const x = 1
        """
        header = build_site.parse_header(text)
        self.assertEqual(header['name'], '测试音源')
        self.assertEqual(header['version'], 'v1.2.3')
        self.assertEqual(header['author'], '某作者')

    def test_normalize_version(self):
        self.assertEqual(build_site.normalize_version('1.10.0'), 'v1.10.0')
        self.assertEqual(build_site.normalize_version('v3.2.23'), 'v3.2.23')
        self.assertEqual(build_site.normalize_version('11.11 接口满编版'), 'v11.11')
        self.assertEqual(build_site.normalize_version('260925'), '260925')
        self.assertEqual(build_site.normalize_version(' '), '—')

    def test_author_url_and_missing_fallback(self):
        self.assertEqual(build_site.sanitize_author('https://example.com/a'), '—')
        self.assertEqual(build_site.sanitize_author('http://example.com'), '—')
        self.assertEqual(build_site.sanitize_author(''), '—')
        self.assertEqual(build_site.sanitize_author(' 某作者 '), '某作者')

    def test_collect_sources_override_and_unknown_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'changqing', '//\n * @name 长青原始名\n * @version 1.3.0\n * @author SVIP\n')
            _write_latest(root, 'newsrc', '/*!\n * @name 新音源\n * @version 2.0.0\n * @author https://example.com/u\n */\n')
            _write_latest(root, 'noauthor', '/*!\n * @name 无作者音源\n * @version 1\n */\n')
            sources = build_site.collect_sources(root)
            self.assertEqual([s['id'] for s in sources], ['changqing', 'newsrc', 'noauthor'])

            changqing = sources[0]
            self.assertEqual(changqing['zh'], '长青 SVIP 音源')
            self.assertEqual(changqing['en'], 'ChangQing SVIP')
            self.assertEqual(changqing['author'], '元力菌')
            self.assertEqual(changqing['ver'], 'v1.3.0')

            newsrc = sources[1]
            self.assertEqual(newsrc['zh'], '新音源')
            self.assertEqual(newsrc['en'], '新音源')
            self.assertEqual(newsrc['ver'], 'v2.0.0')
            self.assertEqual(newsrc['author'], '—')

            self.assertEqual(sources[2]['author'], '—')
            self.assertEqual(sources[2]['ver'], 'v1')


class HealthStateTests(unittest.TestCase):
    def test_parse_state_valid_and_invalid(self):
        parsed = build_site.parse_state_text(json.dumps({
            'updated_at': '2026-12-20 10:27',
            'sources': {'a': '可用', 'b': '异常'},
            'hosts': {},
        }))
        self.assertEqual(parsed, ({'a': '可用', 'b': '异常'}, '2026-12-20 10:27'))
        self.assertIsNone(build_site.parse_state_text('{bad json'))
        self.assertIsNone(build_site.parse_state_text('{"sources": []}'))
        self.assertIsNone(build_site.parse_state_text('{"sources": {}, "updated_at": 123}'))

    def test_status_mapping_including_unknown_and_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for source_id in ('a', 'b', 'c', 'd', 'e'):
                _write_latest(root, source_id, f'/*!\n * @name {source_id}\n * @version 1\n * @author 作者\n */\n')
            state = root / 'state.json'
            state.write_text(json.dumps({
                'updated_at': '2026-12-20 10:27',
                'sources': {'a': '可用', 'b': '异常', 'c': '失效', 'd': '未知状态'},
            }), encoding='utf-8')
            data = build_site.build_site_data(root, state_path=str(state), use_git=False)
            statuses = {s['id']: s['status'] for s in data['sources']}
            self.assertEqual(statuses, {'a': 'ok', 'b': 'warn', 'c': 'dead', 'd': 'na', 'e': 'na'})
            self.assertEqual(data['statusUpdatedAt'], '2026-12-20 10:27')

    def test_explicit_state_has_priority_over_local(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author x\n */\n')
            (root / '.health-state.json').write_text(json.dumps({
                'updated_at': 'local',
                'sources': {'a': '失效'},
            }), encoding='utf-8')
            explicit = root / 'explicit.json'
            explicit.write_text(json.dumps({
                'updated_at': 'explicit',
                'sources': {'a': '可用'},
            }), encoding='utf-8')
            statuses, updated = build_site.load_health_state(root, state_path=str(explicit), use_git=False)
            self.assertEqual((statuses, updated), ({'a': '可用'}, 'explicit'))

    def test_missing_or_corrupt_state_falls_back_to_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author x\n */\n')
            (root / '.health-state.json').write_text('{broken', encoding='utf-8')
            self.assertEqual(
                build_site.load_health_state(root, state_path='missing.json', use_git=False),
                ({}, None),
            )
            data = build_site.build_site_data(root, use_git=False)
            self.assertIsNone(data['statusUpdatedAt'])
            self.assertEqual(data['sources'][0]['status'], 'na')

    def test_git_fallback_only_when_enabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author x\n */\n')
            completed = mock.Mock(returncode=0, stdout=json.dumps({
                'updated_at': 'git',
                'sources': {'a': '可用'},
            }).encode('utf-8'))
            with mock.patch('build_site.subprocess.run', return_value=completed) as run:
                statuses, updated = build_site.load_health_state(root, use_git=True)
            self.assertEqual((statuses, updated), ({'a': '可用'}, 'git'))
            run.assert_called_once()


class OutputTests(unittest.TestCase):
    def test_render_and_write_are_deterministic(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'b', '/*!\n * @name b\n * @version 2\n * @author B\n */\n')
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author A\n */\n')
            state = root / 'state.json'
            state.write_text(json.dumps({
                'updated_at': '2026-12-20 10:27',
                'sources': {'a': '可用'},
            }), encoding='utf-8')
            out = root / 'site' / 'data.js'
            args = [
                '--root', str(root),
                '--state', str(state),
                '--output', str(out),
                '--no-git',
                '--generated-at', '2026-01-01T00:00:00Z',
            ]
            self.assertEqual(build_site.main(args), 0)
            first = out.read_text(encoding='utf-8')
            self.assertEqual(build_site.main(args), 0)
            second = out.read_text(encoding='utf-8')
            self.assertEqual(first, second)
            self.assertTrue(first.startswith('/* 此文件由 build_site.py 生成，请勿手工编辑 */\nwindow.LX_SITE_DATA = '))
            payload = first.split('window.LX_SITE_DATA = ', 1)[1].rstrip().rstrip(';')
            data = json.loads(payload)
            self.assertEqual(data['generatedAt'], '2026-01-01T00:00:00Z')
            self.assertEqual(data['statusUpdatedAt'], '2026-12-20 10:27')
            self.assertEqual([s['id'] for s in data['sources']], ['a', 'b'])
            self.assertEqual(data['sources'][0]['status'], 'ok')
            self.assertEqual(data['sources'][1]['status'], 'na')

    def test_sync_site_sources_copies_and_prunes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author A\n */\n')
            _write_latest(root, 'b', '/*!\n * @name b\n * @version 2\n * @author B\n */\n')
            stale = root / 'site' / 'src' / 'old' / 'latest.js'
            stale.parent.mkdir(parents=True)
            stale.write_text('old', encoding='utf-8')

            synced = build_site.sync_site_sources(root)
            self.assertEqual(synced, ['a', 'b'])
            self.assertEqual(
                (root / 'site' / 'src' / 'a' / 'latest.js').read_bytes(),
                (root / 'a' / 'latest.js').read_bytes(),
            )
            self.assertTrue((root / 'site' / 'src' / 'b' / 'latest.js').is_file())
            self.assertFalse(stale.parent.exists())

            target = root / 'site' / 'src' / 'a' / 'latest.js'
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 3\n * @author A\n */\n')
            build_site.sync_site_sources(root)
            self.assertEqual(target.read_bytes(), (root / 'a' / 'latest.js').read_bytes())

    def test_source_date_epoch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'a', '/*!\n * @name a\n * @version 1\n * @author A\n */\n')
            with mock.patch.dict('build_site.os.environ', {'SOURCE_DATE_EPOCH': '1767225600'}):
                data = build_site.build_site_data(root, use_git=False)
            self.assertEqual(data['generatedAt'], '2026-01-01T00:00:00Z')


class RecommendedSourceTests(unittest.TestCase):
    def test_allinone_meta_and_recommended_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_latest(root, 'allinone', '/*!\n * @name 仓库音源整合\n * @version 1.0.0\n * @author pdone\n */\n')
            _write_latest(root, 'xinghai', '/*!\n * @name 星海音乐源\n * @version v3.2.23\n * @author 万去了了\n */\n')
            sources = {item['id']: item for item in build_site.collect_sources(root)}
            self.assertEqual(sources['allinone']['zh'], '仓库音源整合')
            self.assertEqual(sources['allinone']['en'], 'Repository Music Source Integration')
            self.assertEqual(sources['allinone']['author'], 'pdone')
            self.assertTrue(sources['allinone']['recommended'])
            self.assertFalse(sources['xinghai']['recommended'])

    def test_site_markup_has_recommended_badge_without_sort_change(self) -> None:
        root = Path(__file__).resolve().parent.parent
        html = (root / 'site' / 'index.html').read_text(encoding='utf-8')
        self.assertIn("recommended: '推荐'", html)
        self.assertIn("recommended: 'Recommended'", html)
        self.assertIn("recommendedAria: '推荐音源'", html)
        self.assertIn('src-badge', html)
        self.assertIn('recommended === true', html)
        self.assertIn('s.recommended', html)
        filtered = html[html.index('function filteredSources()'):html.index('function renderSources()')]
        self.assertNotIn('recommended', filtered)


if __name__ == '__main__':
    unittest.main()
