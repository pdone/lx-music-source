"""probe.py 的回归测试（仅标准库，核心用例不访问外网）。"""

import json
import socket
import ssl
import tempfile
import threading
import time
import unittest
from collections import Counter
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.error import URLError

import probe


def _hexify(text):
    """把字符串转成连续十六进制转义串（模拟混淆阵列）。"""
    return ''.join(chr(92) + 'x%02x' % byte for byte in text.encode('ascii'))


class NoiseAndTargetTests(unittest.TestCase):
    def test_noise_hosts(self):
        for host in ('github.com', 't.me', 'music.163.com', 'interface3.music.163.com',
                     'dl.stream.qqmusic.qq.com', 'www.kugou.com', 'nmobi.kuwo.cn',
                     'music.migu.cn', 'www.w3.org'):
            self.assertTrue(probe.is_noise_host(host), host)
        for host in ('oiapi.net', 'music-api.gdstudio.xyz', 'api.xcvts.cn', '97.64.37.235'):
            self.assertFalse(probe.is_noise_host(host), host)

    def test_extract_targets_keeps_path_and_counts(self):
        text = (
            'const a = "https://api.example.com/api/items";'
            'const b = "https://api.example.com/api/items";'
            'const c = "https://api.example.com/other";'
            'const q = "https://api.example.com/api/items?x=1";'
            'const n = "https://music.163.com/api/music";'
        )
        targets = probe.extract_targets(text)
        self.assertEqual(set(targets), {'api.example.com', 'music.163.com'})
        self.assertEqual(targets['api.example.com']['/api/items'], 2)
        self.assertEqual(targets['api.example.com']['/other'], 1)

    def test_query_only_paths_keep_host_without_path(self):
        targets = probe.extract_targets('fetch("https://api.example.com/search?q=1")')
        self.assertEqual(set(targets), {'api.example.com'})
        self.assertEqual(probe.choose_path(targets['api.example.com']), '/')

    def test_extract_targets_decodes_hex_fragments(self):
        text = _hexify('http://api.example.com/hex/path')
        self.assertEqual(probe.extract_targets(text)['api.example.com']['/hex/path'], 1)

    def test_extract_targets_joins_ipv4_fragments(self):
        text = _hexify('http://97.') + 'x' + _hexify('64.37.235/')
        targets = probe.extract_targets(text)
        self.assertIn('97.64.37.235', targets)
        self.assertEqual(targets['97.64.37.235']['/'], 1)

    def test_template_hosts_are_ignored(self):
        targets = probe.extract_targets('fetch("https://${domain}${path}")')
        self.assertEqual(targets, {})

    def test_choose_path(self):
        self.assertEqual(
            probe.choose_path(Counter({'/': 5, '/api/b': 2, '/api/a': 2})), '/')
        self.assertEqual(probe.choose_path(Counter({'/': 5})), '/')
        self.assertEqual(probe.choose_path(Counter({'/api/x': 1, '/api/longer': 2})), '/')
        self.assertEqual(probe.choose_path(Counter({'/': 1, '/api/one': 3})), '/api/one')
        self.assertEqual(probe.choose_path(Counter({'/${path}': 3})), '/')

    def test_discover_sources_excludes_noise_and_archive(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'live').mkdir()
            (root / 'live' / 'latest.js').write_text(
                'const u = "https://api.live.example/v1/items";'
                'const v = "https://api.live.example/v1/items";'
                'const n = "https://music.163.com/api";',
                encoding='utf-8')
            (root / 'archive' / 'dead').mkdir(parents=True)
            (root / 'archive' / 'dead' / 'latest.js').write_text(
                'const u = "https://dead.example/";', encoding='utf-8')

            sources, targets = probe.discover_sources(root)
            self.assertEqual(sources, [('live', ['api.live.example'])])
            self.assertEqual(targets, {'api.live.example': '/v1/items'})

    def test_discover_sources_covers_repo_sources(self):
        root = Path(probe.__file__).resolve().parent
        sources, targets = probe.discover_sources(root)
        expected = sorted(path.parent.name for path in root.glob('*/latest.js'))
        self.assertEqual([name for name, _ in sources], expected)
        by_name = dict(sources)
        self.assertIn('doubao', by_name)
        self.assertTrue(by_name['doubao'])
        self.assertTrue(set(by_name['doubao']) <= set(targets))


class ErrorClassificationTests(unittest.TestCase):
    def test_nxdomain(self):
        self.assertEqual(probe.classify_error(socket.gaierror(11001, 'not found')), 'dns_nxdomain')
        self.assertEqual(
            probe.classify_error(URLError(socket.gaierror(11001, 'not found'))), 'dns_nxdomain')

    def test_transient_dns(self):
        self.assertEqual(probe.classify_error(socket.gaierror(11002, 'try again')), 'dns_transient')

    def test_other_kinds(self):
        self.assertEqual(probe.classify_error(URLError(TimeoutError('timed out'))), 'timeout')
        self.assertEqual(probe.classify_error(ConnectionRefusedError('refused')), 'refused')
        self.assertEqual(
            probe.classify_error(ssl.SSLCertVerificationError(1, 'cert')), 'tls')
        self.assertEqual(probe.classify_error(ValueError('bad')), 'other')


class StatusTests(unittest.TestCase):
    def test_resolve_status(self):
        self.assertEqual(probe.resolve_status('ok', 2), (probe.STATUS_OK, 0))
        self.assertEqual(probe.resolve_status('warn', 2), (probe.STATUS_WARN, 0))
        self.assertEqual(
            probe.resolve_status('failed', 0, 'timeout'), (probe.STATUS_WARN, 1))
        self.assertEqual(
            probe.resolve_status('failed', 1, 'timeout'), (probe.STATUS_DEAD, 2))
        self.assertEqual(
            probe.resolve_status('failed', 0, 'dns_nxdomain'), (probe.STATUS_DEAD, 2))

    def test_aggregate_by_source(self):
        rows = [
            {'source': 'a', 'host': 'h1', 'status': probe.STATUS_DEAD},
            {'source': 'a', 'host': 'h2', 'status': probe.STATUS_WARN},
            {'source': 'b', 'host': 'h3', 'status': probe.STATUS_DEAD},
            {'source': 'c', 'host': 'h4', 'status': probe.STATUS_DEAD},
            {'source': 'c', 'host': 'h5', 'status': probe.STATUS_OK},
        ]
        self.assertEqual(
            probe.aggregate_by_source(rows),
            [
                {'source': 'c', 'status': probe.STATUS_OK},
                {'source': 'a', 'status': probe.STATUS_WARN},
                {'source': 'b', 'status': probe.STATUS_DEAD},
            ])

    def test_render_svg_keeps_three_statuses_without_emoji(self):
        rows = [
            {'source': 'a', 'status': probe.STATUS_OK},
            {'source': 'b', 'status': probe.STATUS_WARN},
            {'source': 'c', 'status': probe.STATUS_DEAD},
        ]
        svg = probe.render_svg(rows, '2026-12-05 01:00')
        for status in (probe.STATUS_OK, probe.STATUS_WARN, probe.STATUS_DEAD):
            self.assertIn(status, svg)
        self.assertIn('color-scheme:light dark', svg)
        for icon in probe.STATUS_ICON.values():
            self.assertNotIn(icon, svg)


class LocalServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                code = 200 if self.path == '/' else 404
                self.send_response(code)
                self.end_headers()
                self.wfile.write(b'x')

            def log_message(self, *args):
                pass

        cls.server = HTTPServer(('127.0.0.1', 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_probe_target_ok_and_root_fallback(self):
        self.assertEqual(probe.probe_target('127.0.0.1', '/', self.port).raw, 'ok')
        # 接口路径 404 时回退根路径并取更好的结果
        self.assertEqual(probe.probe_target('127.0.0.1', '/missing', self.port).raw, 'ok')
        self.assertEqual(probe._probe_path('127.0.0.1', '/missing', self.port).raw, 'warn')

    def test_budget_marks_unfinished_as_timeout(self):
        original = probe.probe_target
        probe.probe_target = lambda host, path: (time.sleep(5) or probe.ProbeResult('ok', 200, 0, None))
        try:
            started = time.monotonic()
            results = probe.probe_all({'slow.example': '/'}, budget=0.2)
            elapsed = time.monotonic() - started
        finally:
            probe.probe_target = original
        self.assertLess(elapsed, 2)
        self.assertEqual(results[('slow.example', '/')].error, 'timeout')

    def test_failed_target_is_retried(self):
        calls = []

        def fake_probe(host, path):
            calls.append(host)
            if len(calls) == 1:
                return probe.ProbeResult('failed', None, 1, 'timeout')
            return probe.ProbeResult('ok', 200, 1, None)

        original = probe.probe_target
        probe.probe_target = fake_probe
        try:
            results = probe.probe_all({'retry.example': '/'}, budget=2)
        finally:
            probe.probe_target = original
        self.assertEqual(results[('retry.example', '/')].raw, 'ok')
        self.assertEqual(len(calls), 2)


class StateTests(unittest.TestCase):
    def test_load_state_accepts_legacy_and_missing_error(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'state.json'
            path.write_text(json.dumps({
                'host.example': {'consecutive_failures': 1, 'last_status': '异常'},
            }), encoding='utf-8')
            original = probe.STATE_PATH
            probe.STATE_PATH = path
            try:
                state = probe.load_state()
            finally:
                probe.STATE_PATH = original
        self.assertEqual(state['hosts']['host.example']['consecutive_failures'], 1)
        self.assertEqual(state['sources'], {})


if __name__ == '__main__':
    unittest.main()
