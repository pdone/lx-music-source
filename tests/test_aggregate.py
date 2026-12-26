"""聚合音源本地 mock 回归测试入口（通过 Node 内置测试运行器执行）。"""

from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class AggregateSourceTests(unittest.TestCase):
    def test_node_mock_suite(self) -> None:
        """allinone/tests 下的全部 mock 用例必须在无外网条件下通过。"""
        node = shutil.which('node')
        if not node:
            self.skipTest('未找到 node，跳过聚合源 Node mock 测试')
        test_dir = ROOT / 'allinone' / 'tests'
        files = sorted(str(p) for p in test_dir.glob('*.test.js'))
        self.assertTrue(files, '未找到 allinone/tests/*.test.js')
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


if __name__ == '__main__':
    unittest.main()
