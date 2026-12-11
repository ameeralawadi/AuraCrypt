#include "WinFspDynamic.h"
#include <iostream>
#include <mutex>

typedef NTSTATUS (*PFspFileSystemCreate)(PWSTR, const FSP_FSCTL_VOLUME_PARAMS*, const FSP_FILE_SYSTEM_INTERFACE*, FSP_FILE_SYSTEM**);
typedef NTSTATUS (*PFspFileSystemSetMountPoint)(FSP_FILE_SYSTEM*, PWSTR);
typedef NTSTATUS (*PFspFileSystemStartDispatcher)(FSP_FILE_SYSTEM*, ULONG);
typedef VOID (*PFspFileSystemStopDispatcher)(FSP_FILE_SYSTEM*);
typedef NTSTATUS (*PFspFileSystemRemoveMountPoint)(FSP_FILE_SYSTEM*);
typedef VOID (*PFspFileSystemDelete)(FSP_FILE_SYSTEM*);
typedef NTSTATUS (*PFspFsctlStartService)(VOID);
typedef BOOLEAN (*PFspFileSystemAddDirInfo)(FSP_FSCTL_DIR_INFO*, PVOID, ULONG, PULONG);
typedef NTSTATUS (*PFspPosixMapPermissionsToSecurityDescriptor)(UINT32, UINT32, UINT32, PSECURITY_DESCRIPTOR*);
typedef VOID (*PFspDeleteSecurityDescriptor)(PSECURITY_DESCRIPTOR, NTSTATUS(*)());

namespace {
std::mutex loaderMutex;
struct Exports {
    HMODULE module = nullptr;
    PFspFileSystemCreate create = nullptr;
    PFspFileSystemSetMountPoint setMountPoint = nullptr;
    PFspFileSystemStartDispatcher startDispatcher = nullptr;
    PFspFileSystemStopDispatcher stopDispatcher = nullptr;
    PFspFileSystemRemoveMountPoint removeMountPoint = nullptr;
    PFspFileSystemDelete deleteFileSystem = nullptr;
    PFspFileSystemAddDirInfo addDirInfo = nullptr;
    PFspPosixMapPermissionsToSecurityDescriptor mapSecurity = nullptr;
    PFspDeleteSecurityDescriptor deleteSecurity = nullptr;
};
Exports api;
#ifdef AURACRYPT_TESTING
std::string missingExport;
#endif
FARPROC resolve(HMODULE module, const char* name) {
#ifdef AURACRYPT_TESTING
    if(missingExport == name) { missingExport.clear(); return nullptr; }
#endif
    return GetProcAddress(module,name);
}
}
#ifdef AURACRYPT_TESTING
void WinFspDynamic::testFailNextExportResolution(const std::string& name) {
    std::lock_guard<std::mutex> lock(loaderMutex);
    missingExport=name;
}
#endif

bool WinFspDynamic::init() {
    std::lock_guard<std::mutex> lock(loaderMutex);
    if (api.module) return true;
    Exports candidate;
    
    WCHAR PathBuf[MAX_PATH];
    DWORD Size = sizeof(PathBuf);
    LONG Result = RegGetValueW(HKEY_LOCAL_MACHINE, L"Software\\WOW6432Node\\WinFsp", L"InstallDir", RRF_RT_REG_SZ, 0, PathBuf, &Size);
    if (Result != ERROR_SUCCESS) {
        Size = sizeof(PathBuf);
        Result = RegGetValueW(HKEY_LOCAL_MACHINE, L"Software\\WinFsp", L"InstallDir", RRF_RT_REG_SZ, 0, PathBuf, &Size);
        if (Result != ERROR_SUCCESS) return false;
    }
    
    std::wstring dllPath = std::wstring(PathBuf);
    if (!dllPath.empty() && dllPath.back() == L'\\') {
        dllPath.pop_back();
    }
    
    dllPath += L"\\bin\\winfsp-x64.dll";
    
    candidate.module = LoadLibraryW(dllPath.c_str());
    if (!candidate.module) {
        std::cerr << "WinFspDynamic: LoadLibrary failed" << std::endl;
        return false;
    }
    
    candidate.create = (PFspFileSystemCreate)resolve(candidate.module, "FspFileSystemCreate");
    candidate.setMountPoint = (PFspFileSystemSetMountPoint)resolve(candidate.module, "FspFileSystemSetMountPoint");
    candidate.startDispatcher = (PFspFileSystemStartDispatcher)resolve(candidate.module, "FspFileSystemStartDispatcher");
    candidate.stopDispatcher = (PFspFileSystemStopDispatcher)resolve(candidate.module, "FspFileSystemStopDispatcher");
    candidate.removeMountPoint = (PFspFileSystemRemoveMountPoint)resolve(candidate.module, "FspFileSystemRemoveMountPoint");
    candidate.deleteFileSystem = (PFspFileSystemDelete)resolve(candidate.module, "FspFileSystemDelete");
    candidate.addDirInfo = (PFspFileSystemAddDirInfo)resolve(candidate.module, "FspFileSystemAddDirInfo");
    candidate.mapSecurity = (PFspPosixMapPermissionsToSecurityDescriptor)resolve(candidate.module, "FspPosixMapPermissionsToSecurityDescriptor");
    candidate.deleteSecurity = (PFspDeleteSecurityDescriptor)resolve(candidate.module, "FspDeleteSecurityDescriptor");
    
    if (!candidate.create || !candidate.setMountPoint || !candidate.startDispatcher || 
        !candidate.stopDispatcher || !candidate.removeMountPoint || !candidate.deleteFileSystem || !candidate.addDirInfo || !candidate.mapSecurity || !candidate.deleteSecurity) {
        std::cerr << "WinFspDynamic: Failed to load one or more exports" << std::endl;
        FreeLibrary(candidate.module);
        return false;
    }
    
    
    PFspFsctlStartService s_FspFsctlStartService = (PFspFsctlStartService)resolve(candidate.module, "FspFsctlStartService");
    
    if (s_FspFsctlStartService) {
        // Start the WinFsp driver service (if Demand Start)
        NTSTATUS startStatus = s_FspFsctlStartService();
        if (startStatus != 0) {
            std::cerr << "WinFspDynamic: FspFsctlStartService returned " << std::hex << startStatus << std::endl;
        }
    }
    
    // Publish only a complete table. A failed attempt leaves initialization retryable.
    api=candidate;
    return true;
}

NTSTATUS WinFspDynamic::FileSystemCreate(PWSTR DevicePath, const FSP_FSCTL_VOLUME_PARAMS *VolumeParams, const FSP_FILE_SYSTEM_INTERFACE *Interface, FSP_FILE_SYSTEM **PFileSystem) {
    if (!init()) return STATUS_DLL_NOT_FOUND;
    return api.create(DevicePath, VolumeParams, Interface, PFileSystem);
}

NTSTATUS WinFspDynamic::FileSystemSetMountPoint(FSP_FILE_SYSTEM *FileSystem, PWSTR MountPoint) {
    if (!init()) return STATUS_DLL_NOT_FOUND;
    return api.setMountPoint(FileSystem, MountPoint);
}

NTSTATUS WinFspDynamic::FileSystemStartDispatcher(FSP_FILE_SYSTEM *FileSystem, ULONG ThreadCount) {
    if (!init()) return STATUS_DLL_NOT_FOUND;
    return api.startDispatcher(FileSystem, ThreadCount);
}

VOID WinFspDynamic::FileSystemStopDispatcher(FSP_FILE_SYSTEM *FileSystem) {
    if (!init()) return;
    api.stopDispatcher(FileSystem);
}

NTSTATUS WinFspDynamic::FileSystemRemoveMountPoint(FSP_FILE_SYSTEM *FileSystem) {
    if (!init()) return STATUS_DLL_NOT_FOUND;
    return api.removeMountPoint(FileSystem);
}

VOID WinFspDynamic::FileSystemDelete(FSP_FILE_SYSTEM *FileSystem) {
    if (init() && api.deleteFileSystem) {
        api.deleteFileSystem(FileSystem);
    }
}

BOOLEAN WinFspDynamic::FileSystemAddDirInfo(FSP_FSCTL_DIR_INFO *DirInfo, PVOID Buffer, ULONG Length, PULONG PBytesTransferred) {
    if (init() && api.addDirInfo) {
        return api.addDirInfo(DirInfo, Buffer, Length, PBytesTransferred);
    }
    return FALSE;
}

NTSTATUS WinFspDynamic::PosixMapPermissionsToSecurityDescriptor(UINT32 Uid, UINT32 Gid, UINT32 Mode, PSECURITY_DESCRIPTOR *PSecurityDescriptor) {
    if (!init()) return STATUS_DLL_NOT_FOUND;
    return api.mapSecurity(Uid, Gid, Mode, PSecurityDescriptor);
}

VOID WinFspDynamic::DeleteSecurityDescriptor(PSECURITY_DESCRIPTOR SecurityDescriptor) {
    if (!init()) return;
    api.deleteSecurity(SecurityDescriptor, (NTSTATUS(*)())api.mapSecurity);
}
