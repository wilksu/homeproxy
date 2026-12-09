"""Reject legacy configuration without mutating it."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_generator import BASE, ROOT, UCODE


@unittest.skipUnless(UCODE, 'ucode is required')
class NodeMigrationTests(unittest.TestCase):
    def migrate(self, config):
        with tempfile.TemporaryDirectory() as work:
            source = Path(work) / 'source.json'
            output = Path(work) / 'migrated.json'
            source.write_text(json.dumps(config))
            scripts = ROOT / 'root/etc/homeproxy/scripts'
            result = subprocess.run(
                [UCODE, '-L', str(ROOT / 'tests/support/*.uc'), '-L', str(scripts / '*.uc'),
                 str(scripts / 'migrate_config.uc')],
                env={**os.environ, 'HP_TEST_UCI': str(source), 'HP_TEST_UCI_SAVE': str(output)},
                capture_output=True, text=True, timeout=10,
            )
            return result, json.loads(output.read_text()) if output.exists() else None

    def test_fresh_schema_is_accepted_without_writing(self):
        result, output = self.migrate(copy.deepcopy(BASE))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(output)

    def test_old_schema_requires_reinstall_without_mutation(self):
        for marker in [None, '1']:
            config = copy.deepcopy(BASE)
            config['config']['schema_version'] = marker
            result, output = self.migrate(config)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('fresh configuration', result.stderr)
            self.assertIsNone(output)
