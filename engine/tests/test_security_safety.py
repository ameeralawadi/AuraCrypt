"""Disposable, isolated native key transactions and same-handle shred identity cases.

Requires the dedicated AURACRYPT_SECURITY_TESTING probe; production USB_Encryptor
has no policy/commit fault hooks. All fixture paths are under a new tests/.runs
folder. No personal keystore, registry PIN, vault, mounted drive or file is used.
"""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

PROBE = Path(sys.argv.pop(1)).resolve()
BACKEND = Path(sys.argv.pop(1)).resolve()
NODE = shutil.which('node')

class NativeSecuritySafety(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runs = Path(__file__).resolve().parent / '.runs'
        runs.mkdir(exist_ok=True)
        cls.temporary = tempfile.TemporaryDirectory(prefix='native-security-', dir=runs)
        cls.root = Path(cls.temporary.name)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def directory(self, name):
        folder = self.root / name
        folder.mkdir()
        (folder / '.security-safety-test').write_text('Disposable test directory.', encoding='utf-8')
        (folder / '.allow-security-faults').write_text('Dedicated test-build faults only.', encoding='utf-8')
        return folder

    def environment(self, folder, fault=None):
        env = os.environ.copy()
        env['AURACRYPT_FILE_KEY_DIR'] = str(folder)
        env.pop('AURACRYPT_TEST_KEY_FAULT', None)
        if fault:
            env['AURACRYPT_TEST_KEY_FAULT'] = fault
        return env

    def probe(self, folder, action, pin='', extra=(), fault=None, expected=0, data=None):
        result = subprocess.run([str(PROBE), action, *map(str, extra)],
                                input=pin+'\n' if data is None else data,
                                text=True, capture_output=True, env=self.environment(folder, fault), timeout=25)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result

    def identity(self, folder, file):
        return json.loads(self.probe(folder, 'identity', extra=(file,)).stdout)

    def shred(self, folder, file, passes, identity):
        return subprocess.run([str(BACKEND), '--shred-job-v2', str(file), str(passes),
                               identity['dev'], identity['ino'], identity['size'], identity['mtimeFiletime']],
                              text=True, capture_output=True, env=self.environment(folder), timeout=25)

    def test_01_parallel_first_publication_has_one_key_generation(self):
        folder = self.directory('parallel')
        def create(_):
            return self.probe(folder, 'create').stdout.strip()
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            fingerprints = list(pool.map(create, range(8)))
        self.assertEqual(len(set(fingerprints)), 1)
        self.assertEqual(len(fingerprints[0]), 64)
        original = (folder / '.AuraCrypt_master.key').read_bytes()
        self.probe(folder, 'create')
        self.assertEqual((folder / '.AuraCrypt_master.key').read_bytes(), original)
        self.assertFalse((folder / '.AuraCrypt_master.transaction').exists())

    def test_02_native_identity_matches_node_bigint_and_rejects_replacement_or_mtime(self):
        self.assertIsNotNone(NODE, 'Node is required to compare the desktop identity protocol.')
        folder = self.directory('identity')
        file = folder / 'target.bin'
        file.write_bytes(b'approved original bytes')
        approved = self.identity(folder, file)
        code = "const fs=require('fs');const s=fs.lstatSync(process.argv[1],{bigint:true});console.log(JSON.stringify({dev:s.dev.toString(),ino:s.ino.toString(),size:s.size.toString(),mtimeFiletime:(s.mtimeNs/100n+116444736000000000n).toString()}));"
        node = subprocess.run([NODE, '-e', code, str(file)], text=True, capture_output=True, check=True, timeout=10)
        self.assertEqual(json.loads(node.stdout), approved)
        retained = folder / 'retained-original.bin'
        file.rename(retained)
        file.write_bytes(b'a different file now occupies this path')
        replacement = file.read_bytes()
        rejected = self.shred(folder, file, 3, approved)
        self.assertEqual(rejected.returncode, 2, rejected.stderr)
        self.assertIn('No bytes were overwritten', rejected.stderr)
        self.assertEqual(file.read_bytes(), replacement)
        self.assertEqual(retained.read_bytes(), b'approved original bytes')
        approved = self.identity(folder, file)
        stamp = file.stat().st_mtime_ns
        os.utime(file, ns=(stamp, stamp+2_000_000_000))
        rejected = self.shred(folder, file, 7, approved)
        self.assertEqual(rejected.returncode, 2, rejected.stderr)
        self.assertEqual(file.read_bytes(), replacement)
        self.assertEqual(retained.read_bytes(), b'approved original bytes')

    def test_03_approved_three_and_seven_pass_remove_only_verified_fixture(self):
        folder = self.directory('shred')
        keep = folder / 'keep.bin'
        keep.write_bytes(b'Keep these bytes.')
        for passes in (3, 7):
            file = folder / ('remove-'+str(passes)+'.bin')
            file.write_bytes(os.urandom(8193))
            result = self.shred(folder, file, passes, self.identity(folder, file))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(file.exists())
            self.assertEqual(keep.read_bytes(), b'Keep these bytes.')
        self.assertFalse(list(folder.glob('*.tmp')))

    def test_04_policy_and_commit_failures_do_not_replace_key(self):
        incoming = self.directory('incoming')
        current = self.directory('current')
        fingerprint_a = self.probe(incoming, 'create').stdout.strip()
        backup = incoming / 'raw-export.bin'
        self.probe(incoming, 'export', extra=(backup,))
        self.assertEqual(backup.stat().st_size, 76)
        fingerprint_b = self.probe(current, 'create').stdout.strip()
        self.assertNotEqual(fingerprint_a, fingerprint_b)
        self.probe(current, 'change', data='\n1234\n')
        key_path = current / '.AuraCrypt_master.key'
        before = key_path.read_bytes()
        for fault in ('policy', 'commit'):
            failed = self.probe(current, 'import', extra=(backup,), fault=fault, expected=1)
            self.assertIn('not replaced', failed.stderr)
            self.assertEqual(key_path.read_bytes(), before)
            self.assertTrue((current / '.pin-enabled').exists())
            self.assertEqual(self.probe(current, 'verify', pin='1234').stdout.strip(), fingerprint_b)
            self.assertFalse((current / '.AuraCrypt_master.transaction').exists())
        self.assertTrue(any(path.read_bytes() == before for path in current.glob('.AuraCrypt_master.key.previous-*')))

    def test_05_interrupted_transaction_recovers_policy_for_old_or_new_record(self):
        incoming = self.directory('crash-incoming')
        current = self.directory('crash-current')
        fingerprint_a = self.probe(incoming, 'create').stdout.strip()
        backup = incoming / 'raw-export.bin'
        self.probe(incoming, 'export', extra=(backup,))
        fingerprint_b = self.probe(current, 'create').stdout.strip()
        self.probe(current, 'change', data='\n5678\n')
        before = (current / '.AuraCrypt_master.key').read_bytes()
        self.probe(current, 'import', extra=(backup,), fault='crash-after-policy', expected=91)
        self.assertTrue((current / '.AuraCrypt_master.transaction').exists())
        self.assertEqual((current / '.AuraCrypt_master.key').read_bytes(), before)
        self.assertEqual(self.probe(current, 'verify', pin='5678').stdout.strip(), fingerprint_b)
        self.assertFalse((current / '.AuraCrypt_master.transaction').exists())
        self.probe(current, 'import', extra=(backup,), fault='crash-after-commit', expected=92)
        self.assertTrue((current / '.AuraCrypt_master.transaction').exists())
        self.assertEqual(self.probe(current, 'verify').stdout.strip(), fingerprint_a)
        self.assertFalse((current / '.pin-enabled').exists())
        self.assertFalse((current / '.AuraCrypt_master.transaction').exists())
        self.assertTrue(any(path.read_bytes() == before for path in current.glob('.AuraCrypt_master.key.previous-*')))

    def test_06_key_lease_blocks_other_process_then_releases(self):
        folder = self.directory('lease')
        expected = self.probe(folder, 'create').stdout.strip()
        holder = subprocess.Popen([str(PROBE), 'hold'], text=True, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.environment(folder))
        try:
            self.assertEqual(holder.stdout.readline().strip(), 'READY')
            started = time.monotonic()
            blocked = self.probe(folder, 'create', expected=1)
            self.assertGreaterEqual(time.monotonic()-started, 14)
            self.assertIn('Another file or key operation', blocked.stderr)
            holder.communicate('\n', timeout=10)
            self.assertEqual(holder.returncode, 0)
            self.assertEqual(self.probe(folder, 'create').stdout.strip(), expected)
        finally:
            if holder.poll() is None:
                holder.communicate('\n', timeout=10)

if __name__ == '__main__':
    unittest.main()
