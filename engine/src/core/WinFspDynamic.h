#pragma once
#include <windows.h>
#include <string>
#undef _ReadWriteBarrier
#include <winfsp/winfsp.h>

class WinFspDynamic {
public:
    static bool init();
#ifdef AURACRYPT_TESTING
    // Must be set before successful initialization; does not load another DLL.
    static void testFailNextExportResolution(const std::string& name);
#endif
    static NTSTATUS FileSystemCreate(PWSTR DevicePath, const FSP_FSCTL_VOLUME_PARAMS *VolumeParams, const FSP_FILE_SYSTEM_INTERFACE *Interface, FSP_FILE_SYSTEM **PFileSystem);
    static NTSTATUS FileSystemSetMountPoint(FSP_FILE_SYSTEM *FileSystem, PWSTR MountPoint);
    static NTSTATUS FileSystemStartDispatcher(FSP_FILE_SYSTEM *FileSystem, ULONG ThreadCount);
    static VOID FileSystemStopDispatcher(FSP_FILE_SYSTEM *FileSystem);
    static NTSTATUS FileSystemRemoveMountPoint(FSP_FILE_SYSTEM *FileSystem);
    static VOID FileSystemDelete(FSP_FILE_SYSTEM *FileSystem);
    static BOOLEAN FileSystemAddDirInfo(FSP_FSCTL_DIR_INFO *DirInfo, PVOID Buffer, ULONG Length, PULONG PBytesTransferred);
    static NTSTATUS PosixMapPermissionsToSecurityDescriptor(UINT32 Uid, UINT32 Gid, UINT32 Mode, PSECURITY_DESCRIPTOR *PSecurityDescriptor);
    static VOID DeleteSecurityDescriptor(PSECURITY_DESCRIPTOR SecurityDescriptor);
};
