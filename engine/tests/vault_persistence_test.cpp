#include "core/AppController.h"
#include <filesystem>
#include <algorithm>
#include <fstream>
#include <iostream>
#include <iterator>
#include <random>
#include <sstream>
#include <stdexcept>
#include <vector>
#include <psapi.h>

#ifndef AURACRYPT_TESTING
#error This target requires AURACRYPT_TESTING on every native translation unit.
#endif

static void check(bool ok,const char* message) { if(!ok) throw std::runtime_error(message); }

// Test access drives actual callbacks and persistence, without mounting a drive.
// Fault injection exists only in the separately compiled test engine.
struct VaultPersistenceTestAccess {
    static bool load(VirtualDrive& drive) { return drive.deserializeDirectory(); }
    static bool dirty(const VirtualDrive& drive) { return drive.m_dirty; }
    static size_t handles(const VirtualDrive& drive) { return drive.m_openHandles.size(); }
    static void faults(VaultCryptoEngine& engine,unsigned writes,unsigned flushes) {
        engine.m_testWriteFailures=writes; engine.m_testFlushFailures=flushes;
    }
    static PVOID create(VirtualDrive& drive,const std::wstring& path,const std::vector<uint8_t>& bytes) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        FSP_FSCTL_FILE_INFO info{}; PVOID context=nullptr;
        check(VirtualDrive::Create(&fs,const_cast<PWSTR>(path.c_str()),0,0,FILE_ATTRIBUTE_NORMAL,nullptr,0,&context,&info)>=0,"create callback failed");
        if(!bytes.empty()) {
            ULONG done=0;
            check(VirtualDrive::Write(&fs,context,const_cast<uint8_t*>(bytes.data()),0,static_cast<ULONG>(bytes.size()),FALSE,FALSE,&done,&info)>=0 && done==bytes.size(),"write callback failed");
        }
        return context;
    }
    static std::vector<uint8_t> read(VirtualDrive& drive,const std::wstring& path,size_t size) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        FSP_FSCTL_FILE_INFO info{}; PVOID context=nullptr;
        check(VirtualDrive::Open(&fs,const_cast<PWSTR>(path.c_str()),0,0,&context,&info)>=0,"open callback failed");
        check(info.FileSize==size,"recovered file size mismatch");
        std::vector<uint8_t> bytes(size);
        if(size) {
            ULONG done=0;
            check(VirtualDrive::Read(&fs,context,bytes.data(),0,static_cast<ULONG>(bytes.size()),&done)>=0 && done==size,"read callback failed");
        }
        VirtualDrive::Close(&fs,context);
        return bytes;
    }
    static void closeHandle(VirtualDrive& drive,PVOID context) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        VirtualDrive::Close(&fs,context);
    }
    static void cleanup(VirtualDrive& drive,PVOID context) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        VirtualDrive::Cleanup(&fs,context,nullptr,0);
    }
    static NTSTATUS writeAt(VirtualDrive& drive,PVOID context,uint64_t offset,const std::vector<uint8_t>& bytes) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive; FSP_FSCTL_FILE_INFO info{}; ULONG done=0;
        return VirtualDrive::Write(&fs,context,const_cast<uint8_t*>(bytes.data()),offset,static_cast<ULONG>(bytes.size()),FALSE,FALSE,&done,&info);
    }
    static void setSize(VirtualDrive& drive,PVOID context,uint64_t size) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive; FSP_FSCTL_FILE_INFO info{};
        check(VirtualDrive::SetFileSize(&fs,context,size,FALSE,&info)>=0 && info.FileSize==size,"set size callback failed");
    }
    static void flush(VirtualDrive& drive,PVOID context) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive; FSP_FSCTL_FILE_INFO info{};
        check(VirtualDrive::Flush(&fs,context,&info)>=0,"flush callback failed");
    }
    static void remove(VirtualDrive& drive,PVOID context) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        VirtualDrive::Cleanup(&fs,context,nullptr,FspCleanupDelete); VirtualDrive::Close(&fs,context);
    }
    static void failDataWrites(VaultCryptoEngine& engine,bool fail) { engine.m_testFailDataWrites=fail; }
    static std::pair<uint64_t,uint64_t> takeCounters(VaultCryptoEngine& engine) {
        auto counted=std::make_pair(engine.m_testSectorsRead,engine.m_testSectorsWritten);
        engine.m_testSectorsRead=engine.m_testSectorsWritten=0; return counted;
    }
    static const LockedBuffer& keyObject(const VaultCryptoEngine& engine) { return engine.m_keyObject; }
    static NTSTATUS setSecurity(VirtualDrive& drive) {
        return drive.m_fspInterface.SetSecurity(nullptr,nullptr,0,nullptr);
    }
    static NTSTATUS attemptCreate(VirtualDrive& drive) {
        FSP_FILE_SYSTEM fs{}; fs.UserContext=&drive;
        FSP_FSCTL_FILE_INFO info{}; PVOID context=nullptr;
        wchar_t path[]=L"\\must-not-create.txt";
        return VirtualDrive::Create(&fs,path,0,0,FILE_ATTRIBUTE_NORMAL,nullptr,0,&context,&info);
    }
    static VaultCryptoEngine& engine(AppController& controller) { return controller.m_vaultEngine; }
    static VirtualDrive* attach(AppController& controller,const std::string& path) {
        controller.m_virtualDrive=new VirtualDrive(&controller.m_vaultEngine);
        controller.m_mountedPath=path; controller.m_mountedMode="primary";
        check(load(*controller.m_virtualDrive),"controller test directory load failed");
        return controller.m_virtualDrive;
    }
    static bool retained(AppController& controller,VirtualDrive* drive,const std::string& path) {
        return controller.m_virtualDrive==drive && controller.m_mountedPath==path && controller.m_mountedMode=="primary";
    }
    static bool released(AppController& controller) {
        return !controller.m_virtualDrive && controller.m_mountedPath.empty() && controller.m_mountedMode.empty() && !controller.m_vaultEngine.isMounted();
    }
};

struct Fixture {
    std::filesystem::path root;
    Fixture() {
        root=std::filesystem::temp_directory_path()/("auracrypt-p1-"+std::to_string(GetCurrentProcessId())+"-"+std::to_string(GetTickCount64()));
        check(std::filesystem::create_directory(root),"disposable directory collision");
    }
    ~Fixture() {
        std::error_code ignored;
        for(std::filesystem::directory_iterator at(root,ignored),end; at!=end; at.increment(ignored)) {
            SetFileAttributesW(at->path().c_str(),FILE_ATTRIBUTE_NORMAL);
            if(ignored) break;
        }
        std::filesystem::remove_all(root,ignored);
    }
};
struct Capture {
    std::ostringstream text;
    std::streambuf* previous;
    Capture():previous(std::cout.rdbuf(text.rdbuf())) {}
    ~Capture() { std::cout.rdbuf(previous); }
};
static std::vector<uint8_t> payload() {
    std::vector<uint8_t> bytes(8193);
    for(size_t at=0;at<bytes.size();++at) bytes[at]=uint8_t(at*37+19);
    return bytes;
}
static void persistenceCase(const std::filesystem::path& path,bool failFlush,bool cleanupFirst) {
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),32ULL*1024*1024,true,"disposable-test-password"),"fixture creation failed");
    check(engine.mountVault(path.wstring(),"disposable-test-password"),"fixture mount failed");
    const auto bytes=payload(); const std::wstring name=L"\\recovered-\u6d4b\u8bd5.bin";
    {
        VirtualDrive drive(&engine);
        check(VaultPersistenceTestAccess::load(drive),"initial directory load failed");
        const auto context=VaultPersistenceTestAccess::create(drive,name,bytes);
        VaultPersistenceTestAccess::faults(engine,failFlush ? 0 : 1,failFlush ? 1 : 0);
        if(cleanupFirst) {
            VaultPersistenceTestAccess::cleanup(drive,context);
            check(VaultPersistenceTestAccess::dirty(drive),"cleanup failure discarded dirty index");
            // Fail again at unmount to verify retention through both call sites.
            VaultPersistenceTestAccess::faults(engine,failFlush ? 0 : 1,failFlush ? 1 : 0);
        }
        check(!drive.unmount(),"injected persistence failure reported success");
        check(engine.isMounted() && drive.recoveryPending(),"failed unmount released crypto or recovery state");
        check(VaultPersistenceTestAccess::dirty(drive),"failed unmount discarded dirty index");
        check(VaultPersistenceTestAccess::handles(drive)==1,"failed unmount discarded open contexts");
        check(drive.statistics()==std::make_pair(uint64_t(bytes.size()),uint64_t(1)),"failed unmount discarded nodes");
        check(drive.unmount(),"persistence retry failed after injected I/O recovered");
        check(!engine.isMounted() && !drive.recoveryPending(),"successful retry retained mounted state");
    }
    check(engine.mountVault(path.wstring(),"disposable-test-password"),"reopen after retry failed");
    VirtualDrive recovered(&engine);
    check(VaultPersistenceTestAccess::load(recovered),"persisted directory invalid after retry");
    check(VaultPersistenceTestAccess::read(recovered,name,bytes.size())==bytes,"payload mismatch after persistence retry and reopen");
    check(VaultPersistenceTestAccess::setSecurity(recovered)==STATUS_NOT_SUPPORTED,"ACL setter falsely reported success");
    check(recovered.unmount(),"final unmount failed");
}
static void controllerCase(const std::filesystem::path& path) {
    AppController controller(nullptr); auto& engine=VaultPersistenceTestAccess::engine(controller);
    check(engine.createVault(path.wstring(),32ULL*1024*1024,true,"primary-test-password",8ULL*1024*1024,"hidden-test-password"),"controller fixture creation failed");
    check(engine.mountVault(path.wstring(),"primary-test-password"),"controller fixture open failed");
    auto* drive=VaultPersistenceTestAccess::attach(controller,path.u8string());
    VaultPersistenceTestAccess::create(*drive,L"\\pending.bin",payload());
    // Probe another password on the same file while the primary RW handle lives.
    check(engine.authenticateVault(path.wstring(),"hidden-test-password","hidden"),"candidate probe could not coexist with active RW handle");
    check(engine.isMounted() && !engine.isHiddenVolumeMounted() && !engine.isReadOnly(),"candidate probe replaced active volume");
    {
        Capture capture;
        controller.handleCommand("mount_vault|"+path.u8string()+"|incorrect-test-password|auto");
        check(capture.text.str().find("\"success\":false")!=std::string::npos,"wrong-password switch did not fail");
        check(VaultPersistenceTestAccess::retained(controller,drive,path.u8string()) && VaultPersistenceTestAccess::dirty(*drive),"wrong-password switch closed active dirty volume");
        VaultPersistenceTestAccess::faults(engine,1,0);
        controller.handleCommand("dismount_vault");
        check(VaultPersistenceTestAccess::retained(controller,drive,path.u8string()),"controller deleted failed-unmount drive");
        check(capture.text.str().find("\"recoveryPending\":true")!=std::string::npos,"controller did not expose recovery state");
        VaultPersistenceTestAccess::faults(engine,0,1);
        check(!controller.prepareShutdown(),"shutdown acknowledged injected flush failure");
        check(VaultPersistenceTestAccess::retained(controller,drive,path.u8string()),"failed shutdown released pending state");
        check(capture.text.str().find("\"action\":\"vault_shutdown\",\"success\":false")!=std::string::npos,"shutdown failure acknowledgement absent");
        check(controller.prepareShutdown(),"shutdown retry failed");
        check(VaultPersistenceTestAccess::released(controller),"successful shutdown did not clear state");
    }
}
static void openFileCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    AppController controller(nullptr); auto& engine=Access::engine(controller);
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"primary-test-password") && engine.mountVault(path.wstring(),"primary-test-password"),"open file fixture failed");
    auto* drive=Access::attach(controller,path.u8string());
    PVOID context=Access::create(*drive,L"\\open.bin",payload());
    Capture capture;
    controller.handleCommand("prepare_shutdown|if_unused");
    check(Access::retained(controller,drive,path.u8string()) && capture.text.str().find("A file in the vault is open")!=std::string::npos,"an open file did not stop the shutdown");
    Access::closeHandle(*drive,context);
    controller.handleCommand("prepare_shutdown|if_unused");
    check(Access::released(controller),"an unused vault did not close");
    // Lock and Exit keep closing a vault with open files.
    check(engine.mountVault(path.wstring(),"primary-test-password"),"open file reopen failed");
    drive=Access::attach(controller,path.u8string());
    Access::create(*drive,L"\\second.bin",payload());
    controller.handleCommand("prepare_shutdown");
    check(Access::released(controller),"the normal shutdown changed");
}
static void unfinishedMessageCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    AppController controller(nullptr); auto& engine=Access::engine(controller);
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"primary-test-password") && engine.mountVault(path.wstring(),"primary-test-password"),"unfinished message fixture failed");
    auto* drive=Access::attach(controller,path.u8string());
    Access::setSize(*drive,Access::create(*drive,L"\\partial.bin",payload()),1024*1024);
    Access::failDataWrites(engine,true);
    Capture capture;
    controller.handleCommand("dismount_vault");
    check(Access::retained(controller,drive,path.u8string()) && capture.text.str().find("keep only the part that was written")!=std::string::npos,"an incomplete file was not explained");
    controller.handleCommand("dismount_vault");
    check(Access::released(controller) && capture.text.str().find("\"action\":\"vault_dismounted\",\"success\":true")!=std::string::npos,"retry did not close the vault");
}
static void modernReadOnlyCase(const std::filesystem::path& path) {
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),32ULL*1024*1024,true,"disposable-test-password"),"read-only modern fixture creation failed");
    check(SetFileAttributesW(path.c_str(),FILE_ATTRIBUTE_READONLY)!=0,"setting modern read-only attribute failed");
    check(!engine.mountVault(path.wstring(),"disposable-test-password"),"modern read-only fallback was incorrectly offered as a writable mount");
    check(!engine.isMounted(),"rejected modern read-only fallback retained mounted state");
    SetFileAttributesW(path.c_str(),FILE_ATTRIBUTE_NORMAL);
}
static std::vector<uint8_t> readAll(const std::filesystem::path& path) {
    std::ifstream file(path,std::ios::binary);
    check(bool(file),"could not read fixture for comparison");
    return std::vector<uint8_t>(std::istreambuf_iterator<char>(file),std::istreambuf_iterator<char>());
}
static void legacyCase(const std::filesystem::path& path,const std::wstring& generator) {
    // Reuse the existing backward-compatibility fixture generator as a child.
    std::wstring command=L"\""+generator+L"\" \""+path.wstring()+L"\"";
    STARTUPINFOW startup{}; startup.cb=sizeof(startup); PROCESS_INFORMATION process{};
    check(CreateProcessW(generator.c_str(),command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&startup,&process)!=0,"legacy fixture generator failed to launch");
    const DWORD wait=WaitForSingleObject(process.hProcess,30000);
    if(wait!=WAIT_OBJECT_0) {
        TerminateProcess(process.hProcess,124);
        WaitForSingleObject(process.hProcess,5000);
    }
    DWORD code=1; GetExitCodeProcess(process.hProcess,&code);
    CloseHandle(process.hThread); CloseHandle(process.hProcess);
    check(wait==WAIT_OBJECT_0 && code==0,"legacy fixture generator failed or timed out");
    const auto before=readAll(path);
    check(SetFileAttributesW(path.c_str(),FILE_ATTRIBUTE_READONLY)!=0,"setting fixture read-only attribute failed");
    VaultCryptoEngine engine;
    check(engine.mountVault(path.wstring(),"legacy-recovery-password"),"read-only legacy recovery could not open");
    check(engine.isReadOnly(),"legacy recovery was not marked read-only");
    std::vector<uint8_t> block(VaultCryptoEngine::SECTOR_SIZE,0x9a);
    check(!engine.writeSectors(10,1,block),"legacy sector mutation accepted");
    VirtualDrive drive(&engine); check(VaultPersistenceTestAccess::load(drive),"legacy directory recovery failed");
    const std::string text="Legacy data preserved";
    const auto read=VaultPersistenceTestAccess::read(drive,L"\\legacy.txt",text.size());
    check(std::string(read.begin(),read.end())==text,"legacy payload mismatch");
    check(VaultPersistenceTestAccess::attemptCreate(drive)==STATUS_MEDIA_WRITE_PROTECTED,"legacy create mutation accepted");
    check(drive.unmount(),"legacy recovery close failed");
    check(readAll(path)==before,"legacy recovery changed container bytes");
    SetFileAttributesW(path.c_str(),FILE_ATTRIBUTE_NORMAL);
}
// The container exactly as a crash at this moment would leave it, opened like a fresh mount.
static std::vector<uint8_t> afterCrash(const std::filesystem::path& path,const std::wstring& name,size_t size) {
    const auto copy=path.parent_path()/L"crash-image.vault";
    { const auto bytes=readAll(path); std::ofstream(copy,std::ios::binary|std::ios::trunc).write(reinterpret_cast<const char*>(bytes.data()),static_cast<std::streamsize>(bytes.size())); }
    VaultCryptoEngine engine;
    check(engine.mountVault(copy.wstring(),"disposable-test-password"),"crash image did not open");
    VirtualDrive drive(&engine);
    check(VaultPersistenceTestAccess::load(drive),"crash image index is unreadable");
    return VaultPersistenceTestAccess::read(drive,name,size);
}
// Windows sets a file's full size before copying into it. The unwritten part must never expose a deleted file.
static void unwrittenDataCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"disposable-test-password"),"unwritten fixture creation failed");
    check(engine.mountVault(path.wstring(),"disposable-test-password"),"unwritten fixture mount failed");
    VirtualDrive drive(&engine); check(Access::load(drive),"unwritten fixture load failed");
    constexpr size_t full=4*1024*1024,part=1024*1024+100;
    const std::vector<uint8_t> secret(full,0xEE),data(part,0x21);
    const auto old=Access::create(drive,L"\\deleted-secret.bin",secret);
    Access::cleanup(drive,old); Access::remove(drive,old);

    const std::wstring name=L"\\copy.bin";
    Access::takeCounters(engine);
    const auto copy=Access::create(drive,name,{}); Access::setSize(drive,copy,full);
    check(Access::takeCounters(engine).second==0,"setting the size before a copy wrote to the disk");
    check(Access::read(drive,name,full)==std::vector<uint8_t>(full,0),"unwritten file exposed deleted data");
    check(Access::writeAt(drive,copy,0,data)>=0,"partial copy failed");
    auto expected=std::vector<uint8_t>(full,0); std::copy(data.begin(),data.end(),expected.begin());
    check(Access::read(drive,name,full)==expected,"partly copied file exposed deleted data");

    // Another file closing saves the index mid-copy; a crash then must keep only what was really copied.
    const auto other=Access::create(drive,L"\\other.bin",payload()); Access::cleanup(drive,other);
    check(afterCrash(path,name,part)==data,"crash during a copy exposed data that was never written");
    Access::faults(engine,1,0); Access::cleanup(drive,copy);
    check(Access::read(drive,name,full)==expected,"failed completion changed the file");
    check(afterCrash(path,name,part)==data,"failed completion was recorded as complete");
    // Nothing is dirty now except the missing zeros: closing must still finish the file.
    Access::flush(drive,other); Access::cleanup(drive,copy);
    check(afterCrash(path,name,full)==expected,"closed file lost its size or exposed deleted data");

    // An explicit flush makes the size durable too, and unmount completes whatever is still open.
    const auto flushed=Access::create(drive,L"\\flushed.bin",{}); Access::setSize(drive,flushed,70000); Access::flush(drive,flushed);
    check(afterCrash(path,L"\\flushed.bin",70000)==std::vector<uint8_t>(70000,0),"flushed size was not durable");
    const auto open=Access::create(drive,L"\\left-open.bin",{}); Access::setSize(drive,open,90001);
    check(drive.unmount(),"unmount with an unfinished file failed");
    check(afterCrash(path,L"\\left-open.bin",90001)==std::vector<uint8_t>(90001,0),"unmount lost an unfinished file");
}
// The host disk fills up mid-copy: other files keep working, and the vault reports it once but can still be closed.
static void hostFullCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"disposable-test-password") && engine.mountVault(path.wstring(),"disposable-test-password"),"host full fixture failed");
    const auto data=payload();
    {
        VirtualDrive drive(&engine); check(Access::load(drive),"host full load failed");
        const auto partial=Access::create(drive,L"\\partial.bin",data); Access::setSize(drive,partial,1024*1024);
        const auto also=Access::create(drive,L"\\also.bin",data); Access::setSize(drive,also,1024*1024);
        Access::failDataWrites(engine,true);
        Access::cleanup(drive,partial);
        check(!Access::dirty(drive) && afterCrash(path,L"\\partial.bin",data.size())==data,"a failed fill blocked the index save");
        Access::failDataWrites(engine,false);
        Access::create(drive,L"\\next.bin",data);
        Access::failDataWrites(engine,true);
        Access::faults(engine,0,1);
        check(!drive.unmount() && !drive.unfinishedFiles(),"an index failure was reported as an unfinished file");
        check(!drive.unmount() && drive.unfinishedFiles() && drive.recoveryPending() && engine.isMounted(),"unfinished files were not reported");
        check(afterCrash(path,L"\\next.bin",data.size())==data,"an unfinished file kept other files out of the index");
        Access::faults(engine,0,1);
        check(!drive.unmount(),"retry ignored an index failure");
        check(drive.unmount() && !engine.isMounted(),"a full host disk kept the vault open");
        Access::failDataWrites(engine,false);
    }
    for(auto name:{L"\\partial.bin",L"\\also.bin",L"\\next.bin"}) check(afterCrash(path,name,data.size())==data,"host full lost written data");
}
// Copying must cost about one write of the file and no reads of the space it replaces.
static void copyCostCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"disposable-test-password") && engine.mountVault(path.wstring(),"disposable-test-password"),"copy cost fixture failed");
    VirtualDrive drive(&engine); check(Access::load(drive),"copy cost load failed");
    constexpr uint64_t chunk=256*1024,size=8*chunk+5;
    const std::vector<uint8_t> block(chunk,0x42);
    Access::cleanup(drive,Access::create(drive,L"\\first.bin",{})); // the first save after mounting writes the whole index
    Access::takeCounters(engine);
    const auto file=Access::create(drive,L"\\big.bin",{}); Access::setSize(drive,file,size);
    for(uint64_t at=0;at<8*chunk;at+=chunk) check(Access::writeAt(drive,file,at,block)>=0,"chunk failed");
    check(Access::writeAt(drive,file,8*chunk,{1,2,3,4,5})>=0,"tail failed");
    Access::cleanup(drive,file);
    const auto used=Access::takeCounters(engine);
    check(used.first==0,"a plain copy read back the space it replaced");
    check(used.second==8*chunk/VaultCryptoEngine::SECTOR_SIZE+2,"a plain copy wrote more than its data and one index sector");
    // Removed names must not linger in the part of the index that is no longer used.
    std::vector<PVOID> many;
    for(int i=0;i<60;++i) many.push_back(Access::create(drive,L"\\private-"+std::to_wstring(i)+std::wstring(100,L'n'),{}));
    Access::cleanup(drive,file); for(auto context:many) Access::remove(drive,context);
    std::vector<uint8_t> index; check(engine.readSectors(1,VaultCryptoEngine::DIRECTORY_SECTORS-1,index),"index read failed");
    check(std::all_of(index.begin(),index.end(),[](uint8_t b){return b==0;}),"deleted names were left in the index");
    check(drive.unmount(),"copy cost unmount failed");
}
// Random writes, resizes, flushes and closes against a plain in-memory copy, over space full of deleted data.
static void randomizedCase(const std::filesystem::path& path) {
    using Access=VaultPersistenceTestAccess;
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),16ULL*1024*1024,true,"disposable-test-password") && engine.mountVault(path.wstring(),"disposable-test-password"),"random fixture failed");
    VirtualDrive drive(&engine); check(Access::load(drive),"random load failed");
    const auto old=Access::create(drive,L"\\old.bin",std::vector<uint8_t>(12*1024*1024,0xEE));
    Access::cleanup(drive,old); Access::remove(drive,old);
    std::mt19937 random(20261210); auto below=[&](size_t n){return size_t(random()%n);};
    struct File { std::wstring name; PVOID context; std::vector<uint8_t> model; };
    std::vector<File> files;
    for(int i=0;i<3;++i) { File f{L"\\r"+std::to_wstring(i),nullptr,{}}; f.context=Access::create(drive,f.name,{}); files.push_back(f); }
    for(int step=0;step<3000;++step) {
        auto& f=files[below(files.size())];
        const size_t pick=below(10);
        if(pick<6) {
            size_t at=below(120000),length=1+below(40000);
            if(below(2)) at&=~size_t(4095); if(below(2)) length=(length+4095)&~size_t(4095);
            std::vector<uint8_t> bytes(length); for(auto& b:bytes) b=uint8_t(1+below(200));
            check(Access::writeAt(drive,f.context,at,bytes)>=0,"random write failed");
            if(f.model.size()<at+length) f.model.resize(at+length,0);
            std::copy(bytes.begin(),bytes.end(),f.model.begin()+at);
        } else if(pick<8) { const size_t size=below(170000); Access::setSize(drive,f.context,size); f.model.resize(size,0); }
        else if(pick==8) Access::flush(drive,f.context);
        else Access::cleanup(drive,f.context);
        check(Access::read(drive,f.name,f.model.size())==f.model,"random operations changed file contents");
    }
    check(drive.unmount(),"random unmount failed");
    check(engine.mountVault(path.wstring(),"disposable-test-password"),"random reopen failed");
    VirtualDrive reopened(&engine); check(Access::load(reopened),"random reload failed");
    for(const auto& f:files) check(Access::read(reopened,f.name,f.model.size())==f.model,"reopened contents differ");
}
// The open volume's key schedule must sit in pages Windows reports as locked, so it never reaches the page file.
static void lockedKeyCase(const std::filesystem::path& path) {
    VaultCryptoEngine engine;
    check(engine.createVault(path.wstring(),32ULL*1024*1024,true,"locked-key-password"),"locked-key fixture creation failed");
    check(engine.mountVault(path.wstring(),"locked-key-password"),"locked-key fixture mount failed");
    const auto& object=VaultPersistenceTestAccess::keyObject(engine);
    check(object.data() && object.locked(),"vault key object was not locked");
    PSAPI_WORKING_SET_EX_INFORMATION info{}; info.VirtualAddress=object.data();
    check(QueryWorkingSetEx(GetCurrentProcess(),&info,sizeof(info))!=0,"working-set query failed");
    check(info.VirtualAttributes.Valid && info.VirtualAttributes.Locked,"Windows does not report the vault key page as locked");
    engine.dismountVault();
    check(!object.data(),"vault key object survived dismount");
}
int wmain(int argc,wchar_t** argv) {
    try {
        Fixture fixture;
        if(argc>1 && std::wstring(argv[1])==L"loader") {
            WinFspDynamic::testFailNextExportResolution("FspFileSystemStartDispatcher");
            check(!WinFspDynamic::init(),"incomplete WinFSP export table accepted");
            check(WinFspDynamic::init(),"WinFSP init was not retryable after failed export resolution");
            check(WinFspDynamic::init(),"fully initialized WinFSP loader regressed");
        } else if(argc>2 && std::wstring(argv[1])==L"legacy") {
            legacyCase(fixture.root/L"legacy.vault",argv[2]);
        } else {
            persistenceCase(fixture.root/L"write.vault",false,false);
            persistenceCase(fixture.root/L"flush.vault",true,false);
            persistenceCase(fixture.root/L"cleanup-write.vault",false,true);
            persistenceCase(fixture.root/L"cleanup-flush.vault",true,true);
            controllerCase(fixture.root/L"controller.vault");
            openFileCase(fixture.root/L"open-file.vault");
            unfinishedMessageCase(fixture.root/L"unfinished.vault");
            modernReadOnlyCase(fixture.root/L"modern-readonly.vault");
            lockedKeyCase(fixture.root/L"locked-key.vault");
            unwrittenDataCase(fixture.root/L"unwritten.vault");
            hostFullCase(fixture.root/L"host-full.vault");
            copyCostCase(fixture.root/L"copy-cost.vault");
            randomizedCase(fixture.root/L"randomized.vault");
        }
        std::cout<<"PASS vault persistence/recovery"<<std::endl; return 0;
    } catch(const std::exception& error) {
        std::cerr<<"FAIL vault persistence/recovery: "<<error.what()<<std::endl; return 1;
    }
}
