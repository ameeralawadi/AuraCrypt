#include "VirtualDrive.h"
#include <algorithm>
#include <cstring>
#include <limits>
#include <iostream>
#include <sddl.h>

namespace {
uint64_t now() { FILETIME ft; GetSystemTimeAsFileTime(&ft); return (uint64_t(ft.dwHighDateTime)<<32)|ft.dwLowDateTime; }
bool descendant(const std::wstring& path,const std::wstring& parent) { return path.size()>parent.size() && path[parent.size()]==L'\\' && _wcsnicmp(path.c_str(),parent.c_str(),parent.size())==0; }
std::wstring parentOf(const std::wstring& path) { auto at=path.find_last_of(L'\\'); return at==0 ? L"\\" : path.substr(0,at); }
bool validPath(const std::wstring& path) {
    if(path.size()<2 || path[0]!=L'\\' || path.back()==L'\\' || path.size()>32760) return false;
    size_t start=1;
    while(start<path.size()) {
        size_t end=path.find(L'\\',start); if(end==std::wstring::npos) end=path.size();
        auto part=path.substr(start,end-start);
        if(part.empty() || part.size()>255 || part==L"." || part==L".." || part.find_first_of(L":*?\"<>|/")!=std::wstring::npos) return false;
        start=end+1;
    }
    return true;
}
#pragma pack(push,1)
struct FATHeader { char magic[8]; uint32_t count; };
struct FATEntry { uint8_t directory; uint64_t size; uint64_t sector; uint32_t sectors; uint16_t nameLength; };
struct FATExtra { uint64_t created, modified; uint32_t attributes; };
#pragma pack(pop)
// ACL changes are not persisted by this filesystem (PersistentAcls is disabled).
NTSTATUS setSecurity(FSP_FILE_SYSTEM*,PVOID,SECURITY_INFORMATION,PSECURITY_DESCRIPTOR) { return STATUS_NOT_SUPPORTED; }
}
VirtualDrive::VirtualDrive(VaultCryptoEngine* engine):m_crypto(engine) {
    HANDLE token=nullptr;
    if(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)) {
        DWORD length=0; GetTokenInformation(token,TokenUser,nullptr,0,&length);
        std::vector<uint8_t> bytes(length);
        if(GetTokenInformation(token,TokenUser,bytes.data(),length,&length)) {
            LPWSTR sid=nullptr;
            if(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(bytes.data())->User.Sid,&sid)) {
                std::wstring sddl=L"O:"+std::wstring(sid)+L"G:"+sid+L"D:P(A;;FA;;;"+sid+L")(A;;FA;;;SY)";
                ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(),SDDL_REVISION_1,&m_securityDescriptor,nullptr); LocalFree(sid);
            }
        }
        CloseHandle(token);
    }
    m_fspInterface.GetVolumeInfo=GetVolumeInfo; m_fspInterface.GetSecurityByName=GetSecurityByName;
    m_fspInterface.Create=Create; m_fspInterface.Open=Open; m_fspInterface.Overwrite=Overwrite;
    m_fspInterface.Read=Read; m_fspInterface.Write=Write; m_fspInterface.Flush=Flush;
    m_fspInterface.Cleanup=Cleanup; m_fspInterface.Close=Close; m_fspInterface.GetFileInfo=GetFileInfo;
    m_fspInterface.SetBasicInfo=SetBasicInfoStub; m_fspInterface.SetFileSize=SetFileSize;
    m_fspInterface.CanDelete=CanDelete; m_fspInterface.Rename=Rename; m_fspInterface.GetSecurity=GetSecurity;
    m_fspInterface.SetSecurity=setSecurity; m_fspInterface.ReadDirectory=ReadDirectory; m_fspInterface.GetDirInfoByName=GetDirInfoByName;
}
VirtualDrive::~VirtualDrive() {
    // Owners normally call unmount and retain this object on failure. This final
    // guard also prevents an accidental delete from discarding a recoverable index.
    while(!unmount()) {
        std::cerr << "Vault persistence failed during destruction; retaining state and retrying." << std::endl;
        Sleep(5000);
    }
    if(m_securityDescriptor) LocalFree(m_securityDescriptor);
}
std::wstring VirtualDrive::getHandleName(PVOID context) {
    if(!context) return L"\\";
    auto it=m_openHandles.find(reinterpret_cast<uint64_t>(context));
    return it==m_openHandles.end() ? L"" : it->second;
}
bool VirtualDrive::mount(const std::wstring& letter) {
    if(!m_securityDescriptor || !m_crypto->isMounted() || m_fileSystem || m_recoveryPending || letter.size()!=1 || letter[0]<L'D' || letter[0]>L'Z' || !deserializeDirectory()) return false;
    std::wstring mountPoint=letter+L":";
    if(GetLogicalDrives() & (1u<<(letter[0]-L'A'))) return false;
    FSP_FSCTL_VOLUME_PARAMS params={};
    params.Version=sizeof(params); params.SectorSize=VaultCryptoEngine::SECTOR_SIZE; params.SectorsPerAllocationUnit=1;
    params.MaxComponentLength=255; params.VolumeCreationTime=now(); params.VolumeSerialNumber=0x1337BEEF;
    params.FileInfoTimeout=0; params.SecurityTimeout=1000; params.CasePreservedNames=1; params.UnicodeOnDisk=1;
    params.PersistentAcls=0; params.PostCleanupWhenModifiedOnly=1; params.FlushAndPurgeOnCleanup=1;
    params.UmFileContextIsUserContext2=1; params.ReadOnlyVolume=m_crypto->isReadOnly();
    wcscpy_s(params.FileSystemName,L"AuraCrypt");
    NTSTATUS status=WinFspDynamic::FileSystemCreate(const_cast<PWSTR>(L"WinFsp.Disk"),&params,&m_fspInterface,&m_fileSystem);
    if(status<0) return false;
    m_fileSystem->UserContext=this;
    if(GetEnvironmentVariableW(L"AURACRYPT_DEBUG",nullptr,0)) {
        m_fileSystem->DebugLog=0xffffffff;
        auto setHandle=reinterpret_cast<void(*)(HANDLE)>(GetProcAddress(GetModuleHandleW(L"winfsp-x64.dll"),"FspDebugLogSetHandle"));
        if(setHandle) setHandle(GetStdHandle(STD_ERROR_HANDLE));
    }
    status=WinFspDynamic::FileSystemSetMountPoint(m_fileSystem,mountPoint.data());
    if(status>=0) status=WinFspDynamic::FileSystemStartDispatcher(m_fileSystem,0);
    if(status<0) { WinFspDynamic::FileSystemDelete(m_fileSystem); m_fileSystem=nullptr; return false; }
    m_dispatcherStopped=false;
    return true;
}
bool VirtualDrive::unmount() {
    // Do not hold m_mutex while stopping: an in-flight callback may need it.
    if(m_fileSystem && !m_dispatcherStopped) {
        WinFspDynamic::FileSystemStopDispatcher(m_fileSystem);
        m_dispatcherStopped=true;
    }
    std::lock_guard<std::recursive_mutex> lock(m_mutex);
    if(m_crypto->isMounted() && !m_crypto->isReadOnly() && !persistDirectory(nullptr,true) && (m_ioFailed || !m_unfinishedFiles)) {
        // When only an unfinished file's zeros could not be stored (the host disk is full), the index is already
        // safe: report it once, then let the retry close the vault with that file at the length really written.
        // Leave the stopped filesystem, key, file handle and index alive. A
        // retry rewrites the index and flushes it before releasing any state.
        m_recoveryPending=true; m_unfinishedFiles=m_unfinishedFiles || !m_ioFailed;
        return false;
    }
    if(m_fileSystem) { WinFspDynamic::FileSystemDelete(m_fileSystem); m_fileSystem=nullptr; }
    m_crypto->dismountVault(); m_openHandles.clear(); m_nodes.clear();
    m_dispatcherStopped=false; m_recoveryPending=false; m_unfinishedFiles=false; m_dirty=false; m_ioFailed=false;
    return true;
}
std::pair<uint64_t,uint64_t> VirtualDrive::statistics() {
    std::lock_guard<std::recursive_mutex> lock(m_mutex);
    uint64_t bytes=0,files=0;
    for(const auto& pair:m_nodes) if(!pair.second.isDirectory) { bytes+=pair.second.size; ++files; }
    return {bytes,files};
}
size_t VirtualDrive::openFiles() {
    std::lock_guard<std::recursive_mutex> lock(m_mutex);
    size_t count=0;
    for(const auto& pair:m_openHandles) { auto it=m_nodes.find(pair.second); count+=it!=m_nodes.end() && !it->second.isDirectory; }
    return count;
}
bool VirtualDrive::directoryFits() const {
    size_t size=sizeof(FATHeader);
    for(const auto& pair:m_nodes) size+=sizeof(FATEntry)+sizeof(FATExtra)+pair.first.size()*sizeof(wchar_t);
    return size<=size_t(m_crypto->directorySectors())*VaultCryptoEngine::SECTOR_SIZE;
}
bool VirtualDrive::serializeDirectory() {
    if(!m_dirty || m_crypto->isReadOnly()) return true;
    if(!directoryFits()) return false;
    std::vector<uint8_t> buffer(size_t(m_crypto->directorySectors())*VaultCryptoEngine::SECTOR_SIZE,0);
    WipeGuard wipe{buffer}; // file names are plaintext
    FATHeader header={}; memcpy(header.magic,"AURAFAT2",8); header.count=static_cast<uint32_t>(m_nodes.size()); memcpy(buffer.data(),&header,sizeof(header));
    size_t at=sizeof(header);
    for(const auto& pair:m_nodes) {
        const auto& n=pair.second;
        FATEntry entry={static_cast<uint8_t>(n.isDirectory),std::min(n.size,n.validSize),n.startSector,static_cast<uint32_t>(n.sectorCount),static_cast<uint16_t>(pair.first.size())};
        FATExtra extra={n.created,n.modified,n.attributes};
        memcpy(buffer.data()+at,&entry,sizeof(entry)); at+=sizeof(entry);
        memcpy(buffer.data()+at,&extra,sizeof(extra)); at+=sizeof(extra);
        memcpy(buffer.data()+at,pair.first.data(),pair.first.size()*sizeof(wchar_t)); at+=pair.first.size()*sizeof(wchar_t);
    }
    // Only the used part is written, plus whatever the previous index used so removed names are still cleared.
    // It stays one write: a process killed between two writes would leave an unreadable index.
    const auto used=static_cast<uint32_t>((at+VaultCryptoEngine::SECTOR_SIZE-1)/VaultCryptoEngine::SECTOR_SIZE);
    m_indexSectors=std::max(used,m_indexSectors);
    if(!m_crypto->writeSectors(0,m_indexSectors,buffer)) return false;
    m_indexSectors=used;
    return true;
}
bool VirtualDrive::persistDirectory(VirtualNode* complete,bool completeAll) {
    try {
        bool filled=!complete || fillUnwritten(*complete);
        if(completeAll) for(auto& pair:m_nodes) filled=fillUnwritten(pair.second) && filled;
        // A failed fill never blocks the index, which records only what was really written.
        // File data reaches the disk before the index that points at it: after a power loss the index
        // must not describe sectors that still hold a deleted file's data.
        if((!m_dirty || m_crypto->flush()) && serializeDirectory() && m_crypto->flush()) {
            // Earlier metadata failures are retryable, not permanent latches.
            m_dirty=false; m_ioFailed=false;
            return filled;
        }
    } catch(const std::exception&) {
        // An allocation failure while serializing must retain the same index
        // as an I/O failure, including during the noexcept destructor guard.
    }
    m_ioFailed=true;
    return false;
}
bool VirtualDrive::deserializeDirectory() {
    m_nodes.clear(); m_openHandles.clear(); m_dirty=false; m_ioFailed=false;
    std::vector<uint8_t> buffer;
    WipeGuard wipe{buffer}; // file names are plaintext
    if(!m_crypto->readSectors(0,m_crypto->directorySectors(),buffer)) return false;
    FATHeader header; memcpy(&header,buffer.data(),sizeof(header));
    bool version2=memcmp(header.magic,"AURAFAT2",8)==0;
    if(!version2 && memcmp(header.magic,"AURAFAT1",8)!=0) return false;
    size_t at=sizeof(header);
    std::vector<std::pair<uint64_t,uint64_t>> extents;
    for(uint32_t i=0;i<header.count;++i) {
        if(at+sizeof(FATEntry)+(version2 ? sizeof(FATExtra) : 0)>buffer.size()) return false;
        FATEntry entry; memcpy(&entry,buffer.data()+at,sizeof(entry)); at+=sizeof(entry);
        FATExtra extra={now(),now(),static_cast<uint32_t>(entry.directory ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_ARCHIVE)};
        if(version2) { memcpy(&extra,buffer.data()+at,sizeof(extra)); at+=sizeof(extra); }
        if(entry.nameLength==0 || at+size_t(entry.nameLength)*sizeof(wchar_t)>buffer.size()) return false;
        std::wstring name(reinterpret_cast<wchar_t*>(buffer.data()+at),entry.nameLength); at+=size_t(entry.nameLength)*sizeof(wchar_t);
        if(!validPath(name) || m_nodes.count(name) || entry.size>uint64_t(entry.sectors)*VaultCryptoEngine::SECTOR_SIZE ||
           (entry.sectors && (entry.sector<m_crypto->directorySectors() || entry.sector>m_crypto->getVaultSize()/VaultCryptoEngine::SECTOR_SIZE || entry.sectors>m_crypto->getVaultSize()/VaultCryptoEngine::SECTOR_SIZE-entry.sector))) return false;
        VirtualNode node={name,entry.directory!=0,entry.size,entry.sector,entry.sectors,extra.created,extra.modified,extra.attributes,entry.size};
        m_nodes.emplace(name,node);
        if(entry.sectors) extents.emplace_back(entry.sector,entry.sector+entry.sectors);
    }
    m_indexSectors=m_crypto->directorySectors(); // the first save also clears names an interrupted save left behind
    std::sort(extents.begin(),extents.end());
    for(size_t i=1;i<extents.size();++i) if(extents[i].first<extents[i-1].second) return false;
    for(const auto& pair:m_nodes) { auto parent=parentOf(pair.first); if(parent!=L"\\" && (!m_nodes.count(parent) || !m_nodes.at(parent).isDirectory)) return false; }
    return true;
}
bool VirtualDrive::zeroRange(const VirtualNode& node,uint64_t start,uint64_t end) {
    const uint64_t sectorSize=VaultCryptoEngine::SECTOR_SIZE;
    std::vector<uint8_t> buffer;
    WipeGuard wipe{buffer};
    while(start<end) {
        uint64_t sector=start/sectorSize;
        uint32_t skip=static_cast<uint32_t>(start%sectorSize);
        if(!skip && end-start>=sectorSize) {
            // Whole sectors go out in batches of up to 1 MiB; one call per 4 KiB made large files crawl.
            auto count=static_cast<uint32_t>(std::min<uint64_t>(256,(end-start)/sectorSize));
            buffer.assign(size_t(count)*sectorSize,0);
            if(!m_crypto->writeSectors(node.startSector+sector,count,buffer)) return false;
            start+=uint64_t(count)*sectorSize;
            continue;
        }
        uint32_t amount=static_cast<uint32_t>(std::min<uint64_t>(end-start,sectorSize-skip));
        if(!m_crypto->readSectors(node.startSector+sector,1,buffer)) return false;
        memset(buffer.data()+skip,0,amount);
        if(!m_crypto->writeSectors(node.startSector+sector,1,buffer)) return false;
        SecureZeroMemory(buffer.data(),buffer.size()); // the next batch may reallocate it, freeing this plaintext sector
        start+=amount;
    }
    return true;
}
bool VirtualDrive::fillUnwritten(VirtualNode& node) {
    if(node.validSize>=node.size) return true;
    if(!zeroRange(node,node.validSize,node.size)) return false;
    node.validSize=node.size; m_dirty=true;
    return true;
}
NTSTATUS VirtualDrive::resizeNode(VirtualNode& node,uint64_t size,bool allocationOnly) {
    if(m_crypto->isReadOnly()) return STATUS_MEDIA_WRITE_PROTECTED;
    if(m_ioFailed) return STATUS_IO_DEVICE_ERROR;
    const uint64_t capacity=m_crypto->getVaultSize()/VaultCryptoEngine::SECTOR_SIZE;
    if(size>m_crypto->getVaultSize()) return STATUS_DISK_FULL;
    uint64_t required=(size+VaultCryptoEngine::SECTOR_SIZE-1)/VaultCryptoEngine::SECTOR_SIZE;
    if(required>node.sectorCount) {
        auto candidate=node;
        bool inPlace=node.sectorCount && node.startSector<=capacity && required<=capacity-node.startSector;
        for(const auto& pair:m_nodes) if(&pair.second!=&node && pair.second.sectorCount && node.startSector<pair.second.startSector+pair.second.sectorCount && pair.second.startSector<node.startSector+required) inPlace=false;
        if(!inPlace) {
            std::vector<std::pair<uint64_t,uint64_t>> extents;
            for(const auto& pair:m_nodes) if(pair.second.sectorCount) extents.emplace_back(pair.second.startSector,pair.second.startSector+pair.second.sectorCount);
            std::sort(extents.begin(),extents.end());
            uint64_t start=m_crypto->directorySectors();
            for(auto span:extents) { if(span.first>=start && required<=span.first-start) break; start=std::max(start,span.second); }
            if(start>capacity || required>capacity-start) return STATUS_DISK_FULL;
            candidate.startSector=start;
        }
        candidate.sectorCount=required;
        // Copy using bounded memory. Failed allocations never replace the old extent.
        if(candidate.startSector!=node.startSector && node.sectorCount) {
            for(uint64_t at=0;at<node.sectorCount;) {
                auto count=static_cast<uint32_t>(std::min<uint64_t>(256,node.sectorCount-at)); std::vector<uint8_t> data; WipeGuard wipe{data};
                if(!m_crypto->readSectors(node.startSector+at,count,data) || !m_crypto->writeSectors(candidate.startSector+at,count,data)) return STATUS_IO_DEVICE_ERROR;
                at+=count;
            }
        }
        // New sectors are not zeroed here: bytes past node.validSize are never readable.
        bool moved=candidate.startSector!=node.startSector && node.sectorCount;
        node.startSector=candidate.startSector; node.sectorCount=required;
        // Record the move now: until the index points at the new extent, a crash after the old extent is
        // reused would make this file show another file's bytes.
        if(moved) { m_dirty=true; if(!persistDirectory()) return STATUS_IO_DEVICE_ERROR; }
    }
    if(!allocationOnly) {
        // Growing writes nothing yet: Windows sets the full size before a copy, and zeroing here wrote every file twice.
        node.size=size; node.validSize=std::min(node.validSize,size);
    }
    node.modified=now(); m_dirty=true;
    return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::GetVolumeInfo(FSP_FILE_SYSTEM* fs,FSP_FSCTL_VOLUME_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    uint64_t used=uint64_t(d->m_crypto->directorySectors())*VaultCryptoEngine::SECTOR_SIZE;
    for(const auto& pair:d->m_nodes) used+=pair.second.sectorCount*VaultCryptoEngine::SECTOR_SIZE;
    info->TotalSize=d->m_crypto->getVaultSize(); info->FreeSize=used<info->TotalSize ? info->TotalSize-used : 0;
    const wchar_t label[]=L"AuraCrypt"; info->VolumeLabelLength=sizeof(label)-sizeof(wchar_t); memcpy(info->VolumeLabel,label,info->VolumeLabelLength); return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::GetFileInfo(FSP_FILE_SYSTEM* fs,PVOID context,FSP_FSCTL_FILE_INFO* info) {
    if(!info) return STATUS_SUCCESS;
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex); memset(info,0,sizeof(*info));
    auto name=d->getHandleName(context);
    if(name==L"\\") { info->FileAttributes=FILE_ATTRIBUTE_DIRECTORY; info->CreationTime=info->LastWriteTime=now(); return STATUS_SUCCESS; }
    auto it=d->m_nodes.find(name); if(it==d->m_nodes.end()) return STATUS_OBJECT_NAME_NOT_FOUND;
    const auto& n=it->second;
    info->FileAttributes=n.isDirectory ? FILE_ATTRIBUTE_DIRECTORY : (n.attributes & ~FILE_ATTRIBUTE_DIRECTORY);
    info->FileSize=n.size; info->AllocationSize=n.sectorCount*VaultCryptoEngine::SECTOR_SIZE; info->IndexNumber=std::hash<std::wstring>{}(name);
    info->CreationTime=n.created; info->LastAccessTime=info->LastWriteTime=info->ChangeTime=n.modified; return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::GetSecurityByName(FSP_FILE_SYSTEM* fs,PWSTR path,PUINT32 attributes,PSECURITY_DESCRIPTOR sd,PSIZE_T size) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    std::wstring name(path); bool directory=name==L"\\";
    if(!directory) { auto it=d->m_nodes.find(name); if(it==d->m_nodes.end()) return STATUS_OBJECT_NAME_NOT_FOUND; directory=it->second.isDirectory; }
    if(attributes) *attributes=directory ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
    if(!size) return STATUS_SUCCESS;
    auto length=GetSecurityDescriptorLength(d->m_securityDescriptor);
    NTSTATUS status=STATUS_SUCCESS;
    if(*size<length) status=STATUS_BUFFER_OVERFLOW;
    else if(sd) memcpy(sd,d->m_securityDescriptor,length);
    *size=length; return status;
}
NTSTATUS VirtualDrive::GetSecurity(FSP_FILE_SYSTEM* fs,PVOID context,PSECURITY_DESCRIPTOR sd,PSIZE_T size) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex); auto name=d->getHandleName(context);
    if(name.empty()) return STATUS_INVALID_HANDLE;
    return GetSecurityByName(fs,name.data(),nullptr,sd,size);
}
NTSTATUS VirtualDrive::Create(FSP_FILE_SYSTEM* fs,PWSTR path,UINT32 options,UINT32,UINT32 attributes,PSECURITY_DESCRIPTOR,UINT64 allocation,PVOID* context,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    if(d->m_crypto->isReadOnly()) return STATUS_MEDIA_WRITE_PROTECTED;
    std::wstring name(path); if(!validPath(name)) return STATUS_OBJECT_NAME_INVALID;
    if(d->m_nodes.count(name)) return STATUS_OBJECT_NAME_COLLISION;
    auto parent=parentOf(name); if(parent!=L"\\" && (!d->m_nodes.count(parent)||!d->m_nodes.at(parent).isDirectory)) return STATUS_OBJECT_PATH_NOT_FOUND;
    bool directory=(options&FILE_DIRECTORY_FILE)!=0;
    VirtualNode node={name,directory,0,0,0,now(),now(),directory ? FILE_ATTRIBUTE_DIRECTORY : attributes|FILE_ATTRIBUTE_ARCHIVE};
    d->m_nodes.emplace(name,node);
    auto& added=d->m_nodes.at(name);
    NTSTATUS status=d->directoryFits() ? d->resizeNode(added,directory ? 0 : allocation,true) : STATUS_DISK_FULL;
    if(status<0) { d->m_nodes.erase(name); return status; }
    auto id=d->m_nextHandleId++; d->m_openHandles[id]=name; *context=reinterpret_cast<PVOID>(id); d->m_dirty=true;
    return GetFileInfo(fs,*context,info);
}
NTSTATUS VirtualDrive::Open(FSP_FILE_SYSTEM* fs,PWSTR path,UINT32 options,UINT32,PVOID* context,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex); std::wstring name(path);
    if(name==L"\\") { *context=nullptr; return GetFileInfo(fs,nullptr,info); }
    auto it=d->m_nodes.find(name); if(it==d->m_nodes.end()) return STATUS_OBJECT_NAME_NOT_FOUND;
    if((options&FILE_DIRECTORY_FILE) && !it->second.isDirectory) return STATUS_NOT_A_DIRECTORY;
    if((options&FILE_NON_DIRECTORY_FILE) && it->second.isDirectory) return STATUS_FILE_IS_A_DIRECTORY;
    auto id=d->m_nextHandleId++; d->m_openHandles[id]=it->first; *context=reinterpret_cast<PVOID>(id); return GetFileInfo(fs,*context,info);
}
NTSTATUS VirtualDrive::Read(FSP_FILE_SYSTEM* fs,PVOID context,PVOID buffer,UINT64 offset,ULONG length,PULONG done) {
    *done=0; auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context)); if(it==d->m_nodes.end()) return STATUS_INVALID_HANDLE;
    const auto& n=it->second; if(n.isDirectory) return STATUS_FILE_IS_A_DIRECTORY;
    if(offset>=n.size) return STATUS_END_OF_FILE;
    auto count=static_cast<uint32_t>(std::min<uint64_t>(length,n.size-offset)); if(!count) return STATUS_SUCCESS;
    // Bytes past validSize were never written; return zeros instead of what the sectors held before.
    const auto stored=offset<n.validSize ? static_cast<uint32_t>(std::min<uint64_t>(count,n.validSize-offset)) : 0;
    if(stored) {
        uint64_t first=offset/VaultCryptoEngine::SECTOR_SIZE;
        uint32_t skip=static_cast<uint32_t>(offset%VaultCryptoEngine::SECTOR_SIZE);
        auto sectors=static_cast<uint32_t>((uint64_t(skip)+stored+VaultCryptoEngine::SECTOR_SIZE-1)/VaultCryptoEngine::SECTOR_SIZE);
        std::vector<uint8_t> data; WipeGuard wipe{data};
        if(!d->m_crypto->readSectors(n.startSector+first,sectors,data)) return STATUS_IO_DEVICE_ERROR;
        memcpy(buffer,data.data()+skip,stored);
    }
    memset(static_cast<uint8_t*>(buffer)+stored,0,count-stored);
    *done=count; return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::Write(FSP_FILE_SYSTEM* fs,PVOID context,PVOID buffer,UINT64 offset,ULONG length,BOOLEAN append,BOOLEAN constrained,PULONG done,FSP_FSCTL_FILE_INFO* info) {
    *done=0; auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context)); if(it==d->m_nodes.end()) return STATUS_INVALID_HANDLE;
    auto& n=it->second; if(n.isDirectory) return STATUS_FILE_IS_A_DIRECTORY;
    if(append) offset=n.size;
    if(constrained) { if(offset>=n.size) return GetFileInfo(fs,context,info); length=static_cast<ULONG>(std::min<uint64_t>(length,n.size-offset)); }
    if(!length) return GetFileInfo(fs,context,info);
    if(offset>d->m_crypto->getVaultSize() || length>d->m_crypto->getVaultSize()-offset) return STATUS_DISK_FULL;
    const uint64_t end=offset+length;
    NTSTATUS status=d->resizeNode(n,end,true); if(status<0) return status;
    if(offset>n.validSize && !d->zeroRange(n,n.validSize,offset)) return STATUS_IO_DEVICE_ERROR;
    uint64_t first=offset/VaultCryptoEngine::SECTOR_SIZE; auto skip=static_cast<uint32_t>(offset%VaultCryptoEngine::SECTOR_SIZE);
    auto sectors=static_cast<uint32_t>((uint64_t(skip)+length+VaultCryptoEngine::SECTOR_SIZE-1)/VaultCryptoEngine::SECTOR_SIZE);
    // Only a partly replaced first or last sector needs its old bytes; reading the rest doubled the disk work.
    std::vector<uint8_t> data(size_t(sectors)*VaultCryptoEngine::SECTOR_SIZE,0),old;
    WipeGuard wipeData{data},wipeOld{old};
    const bool keepTail=end<n.validSize && end%VaultCryptoEngine::SECTOR_SIZE;
    if(skip || (keepTail && sectors==1)) {
        if(!d->m_crypto->readSectors(n.startSector+first,1,old)) return STATUS_IO_DEVICE_ERROR;
        memcpy(data.data(),old.data(),old.size());
    }
    if(keepTail && sectors>1) {
        if(!d->m_crypto->readSectors(n.startSector+first+sectors-1,1,old)) return STATUS_IO_DEVICE_ERROR;
        memcpy(data.data()+data.size()-old.size(),old.data(),old.size());
    }
    memcpy(data.data()+skip,buffer,length);
    if(!d->m_crypto->writeSectors(n.startSector+first,sectors,data)) return STATUS_IO_DEVICE_ERROR;
    n.size=std::max(n.size,end); n.validSize=std::max(n.validSize,end); n.modified=now(); d->m_dirty=true; *done=length; return GetFileInfo(fs,context,info);
}
NTSTATUS VirtualDrive::SetFileSize(FSP_FILE_SYSTEM* fs,PVOID context,UINT64 size,BOOLEAN allocation,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context)); if(it==d->m_nodes.end()) return STATUS_INVALID_HANDLE;
    auto status=d->resizeNode(it->second,size,allocation!=0); if(status<0) return status; return GetFileInfo(fs,context,info);
}
NTSTATUS VirtualDrive::Overwrite(FSP_FILE_SYSTEM* fs,PVOID context,UINT32 attributes,BOOLEAN replace,UINT64 allocation,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context)); if(it==d->m_nodes.end()) return STATUS_INVALID_HANDLE;
    auto status=d->resizeNode(it->second,allocation,true); if(status<0) return status;
    it->second.size=it->second.validSize=0; it->second.attributes=replace ? attributes : it->second.attributes|attributes; d->m_dirty=true; return GetFileInfo(fs,context,info);
}
NTSTATUS VirtualDrive::SetBasicInfoStub(FSP_FILE_SYSTEM* fs,PVOID context,UINT32 attributes,UINT64 created,UINT64,UINT64 modified,UINT64,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context));
    if(it!=d->m_nodes.end()) {
        if(d->m_crypto->isReadOnly()) return STATUS_MEDIA_WRITE_PROTECTED;
        if(attributes!=INVALID_FILE_ATTRIBUTES) it->second.attributes=attributes;
        if(created) it->second.created=created; if(modified) it->second.modified=modified; d->m_dirty=true;
    }
    return GetFileInfo(fs,context,info);
}
NTSTATUS VirtualDrive::Flush(FSP_FILE_SYSTEM* fs,PVOID context,FSP_FSCTL_FILE_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto it=d->m_nodes.find(d->getHandleName(context)); // no context: the whole volume
    if(!d->persistDirectory(it==d->m_nodes.end() ? nullptr : &it->second,!context)) return STATUS_IO_DEVICE_ERROR;
    return GetFileInfo(fs,context,info);
}
NTSTATUS VirtualDrive::CanDelete(FSP_FILE_SYSTEM* fs,PVOID context,PWSTR) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    if(d->m_crypto->isReadOnly()) return STATUS_MEDIA_WRITE_PROTECTED;
    auto name=d->getHandleName(context); if(name==L"\\") return STATUS_ACCESS_DENIED;
    if(!d->m_nodes.count(name)) return STATUS_OBJECT_NAME_NOT_FOUND;
    for(const auto& pair:d->m_nodes) if(descendant(pair.first,name)) return STATUS_DIRECTORY_NOT_EMPTY;
    return STATUS_SUCCESS;
}
VOID VirtualDrive::Cleanup(FSP_FILE_SYSTEM* fs,PVOID context,PWSTR,ULONG flags) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    // Delete-on-close never asks CanDelete first, and children left without their folder make the vault unopenable.
    if((flags&FspCleanupDelete) && CanDelete(fs,context,nullptr)>=0) { d->m_nodes.erase(d->getHandleName(context)); d->m_dirty=true; }
    auto it=d->m_nodes.find(d->getHandleName(context));
    auto node=it==d->m_nodes.end() ? nullptr : &it->second;
    // Nothing changed: skip the index rewrite and disk flush.
    if(d->m_dirty || d->m_ioFailed || (node && node->validSize<node->size)) d->persistDirectory(node);
}
VOID VirtualDrive::Close(FSP_FILE_SYSTEM* fs,PVOID context) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex); d->m_openHandles.erase(reinterpret_cast<uint64_t>(context));
}
NTSTATUS VirtualDrive::Rename(FSP_FILE_SYSTEM* fs,PVOID context,PWSTR,PWSTR target,BOOLEAN replace) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    if(d->m_crypto->isReadOnly()) return STATUS_MEDIA_WRITE_PROTECTED;
    auto old=d->getHandleName(context); auto it=d->m_nodes.find(old); if(it==d->m_nodes.end()) return STATUS_INVALID_HANDLE;
    std::wstring name(target); if(!validPath(name) || descendant(name,old)) return STATUS_OBJECT_NAME_INVALID;
    auto parent=parentOf(name); if(parent!=L"\\" && (!d->m_nodes.count(parent)||!d->m_nodes.at(parent).isDirectory)) return STATUS_OBJECT_PATH_NOT_FOUND;
    auto found=d->m_nodes.find(name);
    if(found!=d->m_nodes.end() && found!=it && (!replace||found->second.isDirectory||it->second.isDirectory)) return STATUS_OBJECT_NAME_COLLISION;
    auto previous=d->m_nodes;
    bool replaced=found!=d->m_nodes.end() && found!=it;
    if(replaced) d->m_nodes.erase(found);
    std::vector<std::pair<std::wstring,VirtualNode>> updates;
    for(auto pos=d->m_nodes.begin();pos!=d->m_nodes.end();) {
        if(_wcsicmp(pos->first.c_str(),old.c_str())==0 || descendant(pos->first,old)) {
            auto renamed=name+pos->first.substr(old.size()); auto node=pos->second; node.name=renamed;
            updates.emplace_back(renamed,node); pos=d->m_nodes.erase(pos);
        } else ++pos;
    }
    for(auto& pair:updates) d->m_nodes.emplace(pair.first,pair.second);
    if(!d->directoryFits()) { d->m_nodes=std::move(previous); return STATUS_DISK_FULL; }
    for(auto& pair:d->m_openHandles) if(_wcsicmp(pair.second.c_str(),old.c_str())==0 || descendant(pair.second,old)) pair.second=name+pair.second.substr(old.size());
    d->m_dirty=true;
    // The replaced file's sectors are free now; record that before another file can reuse them.
    if(replaced && !d->persistDirectory()) return STATUS_IO_DEVICE_ERROR;
    return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::GetDirInfoByName(FSP_FILE_SYSTEM* fs,PVOID context,PWSTR path,FSP_FSCTL_DIR_INFO* info) {
    auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto parent=d->getHandleName(context); auto full=parent==L"\\" ? parent+path : parent+L"\\"+path;
    auto it=d->m_nodes.find(full); if(it==d->m_nodes.end()) return STATUS_OBJECT_NAME_NOT_FOUND;
    auto id=d->m_nextHandleId++; d->m_openHandles[id]=it->first;
    GetFileInfo(fs,reinterpret_cast<PVOID>(id),&info->FileInfo); d->m_openHandles.erase(id);
    auto base=it->first.substr(it->first.find_last_of(L'\\')+1); info->Size=static_cast<UINT16>(FIELD_OFFSET(FSP_FSCTL_DIR_INFO,FileNameBuf)+base.size()*sizeof(wchar_t));
    memcpy(info->FileNameBuf,base.data(),base.size()*sizeof(wchar_t)); return STATUS_SUCCESS;
}
NTSTATUS VirtualDrive::ReadDirectory(FSP_FILE_SYSTEM* fs,PVOID context,PWSTR,PWSTR marker,PVOID buffer,ULONG length,PULONG done) {
    *done=0; auto d=static_cast<VirtualDrive*>(fs->UserContext); std::lock_guard<std::recursive_mutex> lock(d->m_mutex);
    auto name=d->getHandleName(context); auto prefix=name==L"\\" ? name : name+L"\\";
    std::vector<std::wstring> names;
    for(const auto& pair:d->m_nodes) if(parentOf(pair.first)==name || _wcsicmp(parentOf(pair.first).c_str(),name.c_str())==0) names.push_back(pair.first);
    std::sort(names.begin(),names.end(),[](const auto& a,const auto& b){return _wcsicmp(a.c_str(),b.c_str())<0;});
    auto add=[&](const std::wstring& base,const FSP_FSCTL_FILE_INFO& fileInfo) {
        std::vector<uint8_t> data(FIELD_OFFSET(FSP_FSCTL_DIR_INFO,FileNameBuf)+base.size()*sizeof(wchar_t)+8,0);
        auto entry=reinterpret_cast<FSP_FSCTL_DIR_INFO*>(data.data()); entry->Size=static_cast<UINT16>(data.size()-8); entry->FileInfo=fileInfo;
        memcpy(entry->FileNameBuf,base.data(),base.size()*sizeof(wchar_t)); return WinFspDynamic::FileSystemAddDirInfo(entry,buffer,length,done)!=0;
    };
    if(!marker) { FSP_FSCTL_FILE_INFO info={}; GetFileInfo(fs,context,&info); if(!add(L".",info)||!add(L"..",info)) return STATUS_SUCCESS; }
    for(const auto& full:names) {
        auto base=full.substr(full.find_last_of(L'\\')+1); if(marker && _wcsicmp(base.c_str(),marker)<=0) continue;
        auto id=d->m_nextHandleId++; d->m_openHandles[id]=full; FSP_FSCTL_FILE_INFO info={}; GetFileInfo(fs,reinterpret_cast<PVOID>(id),&info); d->m_openHandles.erase(id);
        if(!add(base,info)) return STATUS_SUCCESS;
    }
    WinFspDynamic::FileSystemAddDirInfo(nullptr,buffer,length,done); return STATUS_SUCCESS;
}
