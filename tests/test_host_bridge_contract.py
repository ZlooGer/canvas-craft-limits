"""Offline clean-install contract: only disposable sources and synthetic host bytes.

Run: python -I -B tests/test_host_bridge_contract.py -v
No installed Hermes, personal contract, account, desktop or network is used.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
MISSING = 'HERMES_HOST_BRIDGE_MISSING'
GUIDE = 'docs/HERMES-SETUP.md'


class ContractTests(unittest.TestCase):
    def setUp(self):
        artifacts = ROOT / '.artifacts'
        artifacts.mkdir(exist_ok=True)
        temporary = tempfile.TemporaryDirectory(prefix='host-contract-', dir=artifacts)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.provider = self.root / 'hermes-provider'
        self.provider.mkdir()
        self.bootstrap = self.provider / 'bootstrap.py'
        shutil.copyfile(ROOT / 'hermes-provider/bootstrap.py', self.bootstrap)
        # Copy source allowlists only; never traverse hermes-provider's local JSON.
        for folder, pattern in [('service', '*.mjs'), ('widget', 'board.js')]:
            target = self.root / folder
            target.mkdir()
            for source in (ROOT / folder).glob(pattern):
                shutil.copyfile(source, target / source.name)
        spec = importlib.util.spec_from_file_location('fixture_bootstrap', self.bootstrap)
        assert spec is not None and spec.loader is not None
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.contract = self.provider / 'host-bridge-contract.json'
        self.env = {key: value for key, value in os.environ.items()
                    if key.upper() in {'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
                                       'LOCALAPPDATA', 'APPDATA', 'OS'}}
        self.env.update(HOME=str(self.root), USERPROFILE=str(self.root),
                        TMPDIR=str(self.root), TMP=str(self.root), TEMP=str(self.root),
                        HERMES_HOME=str(self.root / 'empty-hermes'),
                        CODEX_HOME=str(self.root / 'empty-codex'))

    def run_child(self, command):
        return subprocess.run(command, cwd=self.root, env=self.env,
                              capture_output=True, text=True, encoding='utf-8', timeout=15)

    def synthetic_contract(self):
        data = b'// synthetic qualified policy; not an installed host\n'
        header = json.dumps({'files': {'out': {'files': {'main': {'files': {
            'index.js': {'offset': '0', 'size': len(data)}}}}}}}).encode()
        archive = self.root / 'synthetic.asar'
        archive.write_bytes(struct.pack('<4I', 4, len(header) + 8, len(header), len(header)) + header + data)
        helper = self.root / 'orchestration-helper.mjs'
        helper.write_bytes(b'// inert fixture\n')
        contract = dict(version=1, platform=sys.platform, host_asar=str(archive),
                        host_main_member='out/main/index.js',
                        source_sha256=hashlib.sha256(data).hexdigest(),
                        file_hashes={str(helper): hashlib.sha256(helper.read_bytes()).hexdigest()})
        self.contract.write_text(json.dumps(contract), encoding='utf-8')
        return contract, archive, helper

    def test_missing_contract_has_actionable_diagnostic_and_does_not_activate_example(self):
        (self.provider / 'host-bridge-contract.example.json').write_text('{}', encoding='utf-8')
        try:
            self.module.qualified_contract()
        except Exception as error:
            self.assertIsInstance(error, ValueError)
            self.assertIn(MISSING, str(error))
            self.assertIn('hermes-provider/host-bridge-contract.json', str(error))
            self.assertIn(GUIDE, str(error))
        else:
            self.fail('Missing local contract must refuse')
        self.assertFalse(self.contract.exists())

    def test_missing_contract_cli_preflight_is_read_only_without_home(self):
        result = self.run_child([sys.executable, '-I', '-B', str(self.bootstrap), '--check-host-bridge'])
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(MISSING, result.stderr)
        self.assertIn(GUIDE, result.stderr)
        self.assertNotIn('Traceback', result.stderr)
        self.assertEqual(result.stdout, '')
        self.assertFalse(self.contract.exists())

    def test_normal_bootstrap_preserves_missing_diagnostic_before_any_runtime_probe(self):
        with patch.object(sys, 'argv', [str(self.bootstrap), '--home', str(self.root / 'absent-home'),
                                       '--launcher', str(self.root / 'absent-launcher')]), \
             patch.object(self.module.subprocess, 'run', side_effect=AssertionError('No runtime probe')), \
             patch.object(self.module.subprocess, 'call', side_effect=AssertionError('No child launch')), \
             patch('sys.stderr') as stderr:
            self.assertEqual(self.module.main(), 1)
            output = ''.join(str(call.args[0]) for call in stderr.write.call_args_list)
            self.assertIn(MISSING, output)
            self.assertIn(GUIDE, output)

    def test_valid_synthetic_contract_cli_preflight_passes_without_launch(self):
        expected, _, _ = self.synthetic_contract()
        self.assertEqual(self.module.qualified_contract(), expected)
        result = self.run_child([sys.executable, '-I', '-B', str(self.bootstrap), '--check-host-bridge'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), 'HERMES_HOST_BRIDGE_OK')
        self.assertEqual(result.stderr, '')
        self.assertEqual(json.loads(self.contract.read_text(encoding='utf-8')), expected)

    def test_existing_version_and_hash_checks_are_not_weakened(self):
        contract, archive, helper = self.synthetic_contract()
        contract['platform'] = 'unqualified-platform'
        self.contract.write_text(json.dumps(contract), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'version is not qualified'):
            self.module.qualified_contract()
        self.synthetic_contract()
        archive.write_bytes(archive.read_bytes()[:-1] + b'X')
        with self.assertRaisesRegex(ValueError, 'policy changed'):
            self.module.qualified_contract()
        self.synthetic_contract()
        helper.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'helper changed'):
            self.module.qualified_contract()

    def test_bad_json_is_not_reported_as_missing_or_replaced_with_example(self):
        self.contract.write_text('{broken', encoding='utf-8')
        with self.assertRaises(json.JSONDecodeError):
            self.module.qualified_contract()
        result = self.run_child([sys.executable, '-I', '-B', str(self.bootstrap), '--check-host-bridge'])
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertNotIn(MISSING, result.stderr)
        self.assertNotIn('Traceback', result.stderr)
        self.assertEqual(self.contract.read_text(encoding='utf-8'), '{broken')

    def test_relay_broker_cli_reports_missing_contract_without_raw_paths(self):
        home = self.root / 'session'
        home.mkdir()
        (home / 'launch.json').write_text(json.dumps({'orchestrator': True, 'sessionId': 'fixture'}), encoding='utf-8')
        self.env['CANVASTTY_TERMINAL_SESSION_ID'] = 'fixture'
        result = self.run_child(['node', str(self.root / 'service/task-relay.mjs'), '--broker', '--home', str(home)])
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(MISSING, result.stderr)
        self.assertIn(GUIDE, result.stderr)
        self.assertNotIn(str(self.root), result.stderr)
        self.assertNotIn('READY', result.stdout)
        self.assertFalse(self.contract.exists())

    def test_lazy_launcher_refuses_only_hermes_before_host_or_runtime_side_effects(self):
        source = """
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHermesLaunch} from './service/hermes-launch.mjs';
import {createCodexPool} from './service/codex.mjs';
const root=process.cwd(),groupId='11111111-1111-4111-8111-111111111111';
const group={id:groupId,name:'fixture',accountIds:['default'],active:null};
let calls=0;
// Construction happens in other providers' service initialization; no contract read here.
const launcher=createHermesLaunch({root:join(root,'runs'),authority:join(root,'absent-auth.json'),
 groups:{get:async()=>({groups:[group]})},executable:join(root,'must-not-execute.exe'),
 host:async()=>{calls++;throw Error('Host must not be called');}});
const missing=e=>e.code==='HERMES_HOST_BRIDGE_MISSING'&&e.message.includes('docs/HERMES-SETUP.md');
await assert.rejects(launcher.environment('prepare',{kind:'hermes-group',provider:'hermes',
 sessionId:'22222222-2222-4222-8222-222222222222',cwd:root,options:{groupId}}),missing);
await assert.rejects(launcher.launch({groupId,cwd:root}),missing);
await assert.rejects(launcher.launchCoordinator({groupId,cwd:root}),missing);
assert.equal(calls,0);
// Exercise another provider through its actual factory with synthetic inventory/probe.
const pool=createCodexPool({root:join(root,'codex-pool'),defaultHome:join(root,'empty-codex'),
 probe:async()=>({status:'READY',fiveHour:10,weekly:10})});
await pool.refresh();
const ready=await pool.dispatch('canvastty.environment.prepare',{provider:'codex',kind:'codex-account',
 sessionId:'33333333-3333-4333-8333-333333333333',cwd:root,options:{accountId:'default'}});
assert.equal(ready.ref.accountId,'default');
console.log('LAZY_HERMES_AND_INDEPENDENT_CODEX_OK');
"""
        (self.root / 'empty-codex').mkdir()
        result = self.run_child(['node', '--input-type=module', '-e', source])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), 'LAZY_HERMES_AND_INDEPENDENT_CODEX_OK')
        self.assertFalse(self.contract.exists())

    def test_local_contract_is_ignored_but_example_remains_publishable(self):
        result = subprocess.run(['git', 'check-ignore', '--no-index', 'hermes-provider/host-bridge-contract.json'],
                                cwd=ROOT, capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = subprocess.run(['git', 'check-ignore', '--no-index', 'hermes-provider/host-bridge-contract.example.json'],
                                cwd=ROOT, capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 1, result.stderr)


if __name__ == '__main__':
    unittest.main()
