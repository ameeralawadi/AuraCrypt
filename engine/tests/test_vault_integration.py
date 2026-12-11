import ctypes, hashlib, json, os, pathlib, queue, shutil, struct, subprocess, tempfile, threading, unittest, wave, zipfile, zlib
ROOT=pathlib.Path(__file__).resolve().parents[1]
RUNS=ROOT/'tests'/'.runs'
RUNS.mkdir(exist_ok=True)
EXE=ROOT/'build-vault/Release/USB_Encryptor.exe'
class Backend:
    def __init__(self):
        self.process=subprocess.Popen([str(EXE),'--vault-only'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8')
        self.messages=queue.Queue()
        def read():
            for line in self.process.stdout:
                try: self.messages.put(json.loads(line))
                except ValueError: self.messages.put({'invalid':line})
        threading.Thread(target=read,daemon=True).start()
        assert self.messages.get(timeout=20).get('status')=='ready'
    def request(self,command,action):
        self.process.stdin.write(command+'\n'); self.process.stdin.flush()
        for _ in range(30):
            msg=self.messages.get(timeout=30)
            if msg.get('action')==action:return msg
        raise AssertionError('No backend reply')
    def close(self):
        if self.process.poll() is None:
            self.process.stdin.write('exit\n'); self.process.stdin.flush()
            try:self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:self.process.kill();self.process.wait();raise
        self.process.stdout.close();self.process.stdin.close()
def encode(value):
    from urllib.parse import quote
    return quote(str(value),safe='')
class RealVaultTests(unittest.TestCase):
    def setUp(self):
        if pathlib.Path('V:/').exists():self.fail('V: is in use; existing drives are never touched by tests')
        self.temp=tempfile.TemporaryDirectory(prefix='suite-',dir=RUNS)
        self.folder=pathlib.Path(self.temp.name)
        self.backend=Backend()
        self.vault=self.folder/'vault مرحبا.vault'
        self.primary='primary | % password\nمرحبا'
        self.hidden='hidden | % password\n秘密'
        cmd='create_vault_v2|'+ '|'.join(map(encode,[self.vault,1,'true',self.primary,self.hidden,'']))
        self.assertTrue(self.backend.request(cmd,'vault_created')['success'])
    def tearDown(self):
        self.backend.close();self.temp.cleanup()
    def mount(self,password,mode='auto',success=True):
        msg=self.backend.request('mount_vault_v2|'+'|'.join(map(encode,[self.vault,password,mode])),'vault_mounted')
        self.assertEqual(msg['success'],success,msg)
        if success:self.assertTrue(pathlib.Path('V:/').exists())
        return msg
    def test_media_documents_and_binary_survive_restarts(self):
        # Byte-for-byte comparison catches corruption for arbitrary file formats; the image decoder tests real opens.
        fixture=self.folder/'fixtures';fixture.mkdir()
        script='''Add-Type -AssemblyName System.Drawing
$b=New-Object Drawing.Bitmap 37,29
for($x=0;$x -lt 37;$x++){for($y=0;$y -lt 29;$y++){$b.SetPixel($x,$y,[Drawing.Color]::FromArgb(($x*7)%256,($y*9)%256,123))}}
foreach($ext in @('Png','Jpeg','Bmp','Gif','Tiff')){$b.Save((Join-Path $args[0] ('image.'+$ext.ToLower())),[Drawing.Imaging.ImageFormat]::$ext)}
$b.Dispose()'''
        scriptPath=self.folder/'fixtures.ps1';scriptPath.write_text(script)
        result=subprocess.run(['powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',str(scriptPath),str(fixture)],capture_output=True); self.assertEqual(result.returncode,0,result.stderr.decode(errors='replace'))
        (fixture/'document.txt').write_text('Hello\nمرحبا\n秘密',encoding='utf-8')
        (fixture/'empty.dat').write_bytes(b'')
        (fixture/'binary.bin').write_bytes(bytes(range(256))*65537+b'unaligned tail')
        with wave.open(str(fixture/'sound.wav'),'wb') as f:f.setnchannels(1);f.setsampwidth(2);f.setframerate(8000);f.writeframes(bytes(16000))
        with zipfile.ZipFile(fixture/'archive.zip','w') as z:z.writestr('nested/message.txt','archive data')
        expected={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in fixture.iterdir()}
        self.assertEqual(self.mount(self.primary)['mountedMode'],'primary')
        drive=pathlib.Path('V:/')
        for p in fixture.iterdir():shutil.copyfile(p,drive/p.name)
        for name,digest in expected.items():self.assertEqual(hashlib.sha256((drive/name).read_bytes()).hexdigest(),digest,name)
        self.mount(self.hidden)
        self.assertEqual([p.name for p in drive.iterdir()],[])
        for p in fixture.iterdir():shutil.copyfile(p,drive/p.name)
        (drive/'hidden-only.txt').write_text('only hidden')
        # Real Windows imaging opens every image directly from the mounted encrypted volume.
        decode=r'Add-Type -AssemblyName System.Drawing; foreach($p in Get-ChildItem -LiteralPath V:\ -Filter image.*){$b=[Drawing.Bitmap]::FromFile($p.FullName); if($b.Width -ne 37 -or $b.Height -ne 29){throw "bad image"}; $b.Dispose()}'
        subprocess.run(['powershell.exe','-NoProfile','-Command',decode],check=True,capture_output=True)
        self.backend.close();self.backend=Backend()
        self.mount(self.primary)
        self.assertFalse((drive/'hidden-only.txt').exists())
        for name,digest in expected.items():self.assertEqual(hashlib.sha256((drive/name).read_bytes()).hexdigest(),digest,'primary '+name)
        self.mount(self.hidden)
        for name,digest in expected.items():self.assertEqual(hashlib.sha256((drive/name).read_bytes()).hexdigest(),digest,'hidden '+name)
        with zipfile.ZipFile(drive/'archive.zip') as z:self.assertEqual(z.read('nested/message.txt'),b'archive data')
        with wave.open(str(drive/'sound.wav')) as w:self.assertEqual(w.getnframes(),8000)
    def test_password_mode_validation_and_no_overwrite(self):
        self.mount('incorrect',success=False)
        self.mount(self.primary,'hidden',False)
        self.mount(self.hidden,'primary',False)
        cmd='create_vault_v2|'+'|'.join(map(encode,[self.vault,1,'false',self.primary,'','']))
        self.assertFalse(self.backend.request(cmd,'vault_created')['success'])
        self.mount(self.primary)
        (pathlib.Path('V:/')/'still-here.txt').write_text('safe')
        self.mount(self.hidden)
        self.assertFalse((pathlib.Path('V:/')/'still-here.txt').exists())
        self.mount(self.primary)
        self.assertEqual((pathlib.Path('V:/')/'still-here.txt').read_text(),'safe')
        invalid=self.backend.request('create_vault|bad|not-a-size|false|pass','vault_created')
        self.assertFalse(invalid['success'])
        self.assertTrue(self.backend.request('status','status')['success'])
    def test_growth_edits_delete_move_and_many_files(self):
        self.mount(self.primary)
        drive=pathlib.Path('V:/');folder=drive/'folder مرحبا';folder.mkdir()
        a=folder/'first.bin';b=folder/'blocker.bin'
        a.write_bytes(b'A'*5000);b.write_bytes(b'B'*8193)
        with a.open('r+b') as f:f.seek(4089);f.write(b'edited-across-boundary');f.seek(0,2);f.write(b'C'*70000);f.flush();os.fsync(f.fileno())
        expected=b'A'*4089+b'edited-across-boundary'+b'A'*(5000-4089-len(b'edited-across-boundary'))+b'C'*70000
        self.assertEqual(a.read_bytes(),expected);self.assertEqual(b.read_bytes(),b'B'*8193)
        with b.open('r+b') as f:f.truncate(3);f.truncate(9000)
        self.assertEqual(b.read_bytes(),b'BBB'+bytes(8997))
        with (folder/'gap.bin').open('wb') as f:f.seek(100001);f.write(b'end')
        self.assertEqual((folder/'gap.bin').read_bytes(),bytes(100001)+b'end')
        for i in range(400):(folder/('long-name-%04d-'%i+'x'*60+'.txt')).write_text(str(i))
        folder.rename(drive/'renamed')
        self.assertEqual(len(list((drive/'renamed').iterdir())),403)
        b=drive/'renamed'/'blocker.bin';b.unlink()
        moved=self.folder/'moved.txt';moved.write_text('moved across volumes');shutil.move(str(moved),str(drive/'moved.txt'));self.assertFalse(moved.exists())
        self.mount(self.hidden);self.mount(self.primary)
        self.assertEqual((drive/'renamed'/'first.bin').read_bytes(),expected)
        self.assertEqual(len(list((drive/'renamed').iterdir())),402)
        self.assertEqual((drive/'moved.txt').read_text(),'moved across volumes')
        shutil.rmtree(drive/'renamed');self.assertFalse((drive/'renamed').exists())
        self.mount(self.hidden);self.mount(self.primary);self.assertFalse((drive/'renamed').exists())
    def delete_on_close(self,folder):
        # Windows skips the file system's "can this be deleted?" question for FILE_FLAG_DELETE_ON_CLOSE.
        kernel=ctypes.WinDLL('kernel32',use_last_error=True);kernel.CreateFileW.restype=ctypes.c_void_p
        DELETE,SHARE_ALL,OPEN_EXISTING,FLAGS=0x10000,7,3,0x04000000|0x02000000
        handle=kernel.CreateFileW(str(folder),DELETE,SHARE_ALL,None,OPEN_EXISTING,FLAGS,None)
        self.assertNotEqual(handle,ctypes.c_void_p(-1).value,ctypes.get_last_error())
        self.assertTrue(kernel.CloseHandle(ctypes.c_void_p(handle)))
    def test_delete_on_close_keeps_a_folder_that_is_not_empty(self):
        self.mount(self.primary)
        drive=pathlib.Path('V:/');full=drive/'full';(full/'inner').mkdir(parents=True);empty=drive/'empty';empty.mkdir()
        (full/'inner'/'keep.txt').write_text('safe')
        self.delete_on_close(empty);self.delete_on_close(full)
        self.assertFalse(empty.exists())
        self.assertEqual((full/'inner'/'keep.txt').read_text(),'safe')
        # An entry without its parent folder makes the whole vault refuse to open.
        self.backend.close();self.backend=Backend()
        self.mount(self.primary)
        self.assertEqual((full/'inner'/'keep.txt').read_text(),'safe');self.assertFalse(empty.exists())
    def test_legacy_vault_recovery_is_read_only(self):
        self.vault=self.folder/'legacy.vault'
        subprocess.run([str(ROOT/'build-vault/Release/legacy_fixture.exe'),str(self.vault)],check=True)
        before=hashlib.sha256(self.vault.read_bytes()).hexdigest()
        msg=self.mount('legacy-recovery-password','primary')
        self.assertTrue(msg['readOnly'])
        self.assertEqual(pathlib.Path('V:/legacy.txt').read_bytes(),b'Legacy data preserved')
        with self.assertRaises(OSError):pathlib.Path('V:/legacy.txt').write_bytes(b'overwrite')
        self.backend.request('dismount_vault','vault_dismounted')
        self.assertEqual(hashlib.sha256(self.vault.read_bytes()).hexdigest(),before)
    def test_tampered_header_is_rejected_without_changes(self):
        with self.vault.open('rb') as f:data=bytearray(f.read(512))
        data[100]^=0x80
        with self.vault.open('r+b') as f:f.write(data)
        before=self.vault.stat().st_mtime_ns
        self.mount(self.primary,'primary',False)
        self.assertFalse(pathlib.Path('V:/').exists())
        self.assertEqual(self.vault.stat().st_mtime_ns,before)
    def test_standard_vault_uses_full_capacity_and_persists(self):
        self.vault=self.folder/'standard.vault'
        command='create_vault_v2|'+'|'.join(map(encode,[self.vault,1,'false',self.primary,'','']))
        self.assertTrue(self.backend.request(command,'vault_created')['success'])
        self.assertEqual(self.mount(self.primary)['volumeSizeBytes'],1024*1024*1024-131072)
        sample=bytes(range(256))*513+b'tail'
        pathlib.Path('V:/standard.bin').write_bytes(sample)
        stats=self.backend.request('status','status')
        self.assertEqual(stats['fileCount'],1);self.assertEqual(stats['usedBytes'],len(sample))
        self.backend.close();self.backend=Backend()
        self.mount(self.primary)
        self.assertEqual(pathlib.Path('V:/standard.bin').read_bytes(),sample)
        self.mount(self.hidden,'hidden',False)
    def test_vault_files_inside_the_open_vault_are_refused(self):
        # Before the guard, these requests froze the engine and V: until Windows restarted.
        self.mount(self.primary)
        inside=pathlib.Path('V:/nested/inner.vault');inside.parent.mkdir();inside.write_bytes(b'\0'*262144)
        for path in (inside,pathlib.Path('\\\\?\\V:\\nested\\inner.vault')):
            msg=self.backend.request('mount_vault_v2|'+'|'.join(map(encode,[path,self.primary,'auto'])),'vault_mounted')
            self.assertFalse(msg['success']);self.assertIn('inside the vault open on V:',msg['message'])
        created=self.backend.request('create_vault_v2|'+'|'.join(map(encode,[pathlib.Path('V:/nested/new.vault'),1,'false',self.primary,'',''])),'vault_created')
        self.assertFalse(created['success']);self.assertIn('Dismount the open vault',created['message'])
        self.assertFalse(pathlib.Path('V:/nested/new.vault').exists())
        fresh=self.backend.request('create_vault_v2|'+'|'.join(map(encode,[pathlib.Path('V:/fresh/new.vault'),1,'false',self.primary,'',''])),'vault_created')
        self.assertFalse(fresh['success']);self.assertFalse(pathlib.Path('V:/fresh').exists())
        self.assertEqual(self.backend.request('status','status')['mountedPath'],str(self.vault))
        self.assertEqual(inside.read_bytes(),b'\0'*262144)
if __name__=='__main__':unittest.main(verbosity=2)
