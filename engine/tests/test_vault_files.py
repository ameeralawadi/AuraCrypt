import hashlib, os, pathlib, queue, shutil, subprocess, tempfile, threading, time, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
class VaultFiles(unittest.TestCase):
    def test_files_survive_primary_hidden_switches(self):
        # This catches discarded crypto writes, broken metadata and cross-volume leakage.
        drive = pathlib.Path('V:/')
        if drive.exists(): self.fail('V: is already in use; close it before running disposable tests')
        with tempfile.TemporaryDirectory(prefix='auracrypt-files-') as folder:
            vault = pathlib.Path(folder)/'isolated.vault'
            process = subprocess.Popen([str(ROOT/'build-vault/Release/vault_mount_host.exe'),str(vault),'V'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8')
            messages=queue.Queue()
            threading.Thread(target=lambda: [messages.put(line.strip()) for line in process.stdout],daemon=True).start()
            def expect(value):
                self.assertEqual(messages.get(timeout=30),value)
            def command(value,reply):
                process.stdin.write(value+'\n');process.stdin.flush();expect(reply)
            try:
                expect('READY')
                command('primary','MOUNTED')
                payload=bytes(range(256))*4097+b'tail'
                (drive/'example.bin').write_bytes(payload)
                self.assertEqual((drive/'example.bin').read_bytes(),payload,'mounted file content is corrupt')
                (drive/'folder').mkdir()
                (drive/'folder'/'nested.txt').write_text('primary volume\nمرحبا',encoding='utf-8')
                (drive/'folder').rename(drive/'renamed')
                self.assertEqual((drive/'renamed'/'nested.txt').read_text(encoding='utf-8'),'primary volume\nمرحبا','renaming a folder lost its children')
                with (drive/'sparse.bin').open('wb') as f:
                    f.write(b'prefix');f.seek(100000);f.write(b'end')
                self.assertEqual((drive/'sparse.bin').read_bytes(),b'prefix'+bytes(99994)+b'end','extended file exposes nonzero garbage')
                try:
                    with (drive/'too-large.bin').open('wb') as f: f.truncate(128*1024*1024)
                except OSError: pass
                else: self.fail('file growth beyond volume capacity reported success')
                command('hidden','MOUNTED')
                self.assertFalse((drive/'example.bin').exists(),'primary file visible in hidden volume')
                (drive/'secret.bin').write_bytes(payload[::-1])
                self.assertEqual((drive/'secret.bin').read_bytes(),payload[::-1])
                command('primary','MOUNTED')
                self.assertEqual((drive/'example.bin').read_bytes(),payload)
                self.assertFalse((drive/'secret.bin').exists())
                self.assertEqual((drive/'renamed'/'nested.txt').read_text(encoding='utf-8'),'primary volume\nمرحبا')
                command('hidden','MOUNTED')
                self.assertEqual((drive/'secret.bin').read_bytes(),payload[::-1])
                command('close','CLOSED')
            finally:
                if process.poll() is None:
                    process.stdin.write('exit\n');process.stdin.flush()
                    try: process.wait(timeout=15)
                    except subprocess.TimeoutExpired: process.kill();process.wait()
                process.stdout.close();process.stdin.close()
if __name__=='__main__': unittest.main(verbosity=2)
