#pragma once
#include <string>
#include <vector>
#include <unordered_map>
#include <windows.h>
#include <mutex>
#undef _ReadWriteBarrier
#include "winfsp/winfsp.h"
#include "WinFspDynamic.h"
#include "VaultCryptoEngine.h"

// We use a simplified FAT/Index node structure to map virtual files to XTS encrypted sectors
struct VirtualNode {
    std::wstring name;
    bool isDirectory;
    uint64_t size;
    uint64_t startSector; // Where it starts in the VaultCryptoEngine
    uint64_t sectorCount;
    uint64_t created = 0, modified = 0;
    uint32_t attributes = FILE_ATTRIBUTE_NORMAL;
    // Bytes actually stored, never more than size. The sectors past it may still hold a deleted file's data,
    // so they read as zeros and are never counted in the saved index until fillUnwritten clears them.
    uint64_t validSize = 0;
};

// Case-insensitive hash and equality for wstring keys (Windows paths are case-insensitive)
struct WStringCaseInsensitiveHash {
    size_t operator()(const std::wstring& s) const {
        size_t h = 0;
        for (wchar_t c : s) {
            h = h * 31 + towlower(c);
        }
        return h;
    }
};
struct WStringCaseInsensitiveEqual {
    bool operator()(const std::wstring& a, const std::wstring& b) const {
        return _wcsicmp(a.c_str(), b.c_str()) == 0;
    }
};

class VirtualDrive {
public:
    VirtualDrive(VaultCryptoEngine* cryptoEngine);
    ~VirtualDrive();

    bool mount(const std::wstring& driveLetter);
    bool unmount();
    std::pair<uint64_t,uint64_t> statistics();
    // Files (not folders) that a program still holds open on the drive.
    size_t openFiles();
    bool recoveryPending() const { return m_recoveryPending; }
    // The last unmount saved the index but could not store the rest of an unfinished file.
    bool unfinishedFiles() const { return m_unfinishedFiles && !m_ioFailed; }

private:
    std::recursive_mutex m_mutex;
    VaultCryptoEngine* m_crypto;
    FSP_FILE_SYSTEM* m_fileSystem = nullptr;
    bool m_dispatcherStopped = false;
    bool m_recoveryPending = false;
    bool m_unfinishedFiles = false;
    
    // In-memory directory structure (Serialized to Sector 0 in the vault)
    std::unordered_map<std::wstring, VirtualNode, WStringCaseInsensitiveHash, WStringCaseInsensitiveEqual> m_nodes;
    std::unordered_map<uint64_t, std::wstring> m_openHandles;
    uint64_t m_nextHandleId = 1;
    std::wstring getHandleName(PVOID FileContext);

    // WinFSP Callbacks
    static NTSTATUS GetVolumeInfo(FSP_FILE_SYSTEM* FileSystem, FSP_FSCTL_VOLUME_INFO* VolumeInfo);
    static NTSTATUS GetFileInfo(FSP_FILE_SYSTEM *FileSystem, PVOID FileContext, FSP_FSCTL_FILE_INFO *FileInfo);
    static NTSTATUS GetSecurityByName(FSP_FILE_SYSTEM* FileSystem, PWSTR FileName, PUINT32 PFileAttributes, PSECURITY_DESCRIPTOR SecurityDescriptor, PSIZE_T PSecurityDescriptorSize);
    static NTSTATUS GetSecurity(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PSECURITY_DESCRIPTOR SecurityDescriptor, PSIZE_T PSecurityDescriptorSize);
    static NTSTATUS SetBasicInfoStub(FSP_FILE_SYSTEM *FileSystem, PVOID FileContext, UINT32 FileAttributes, UINT64 CreationTime, UINT64 LastAccessTime, UINT64 LastWriteTime, UINT64 ChangeTime, FSP_FSCTL_FILE_INFO *FileInfo);
    static NTSTATUS Create(FSP_FILE_SYSTEM* FileSystem, PWSTR FileName, UINT32 CreateOptions, UINT32 GrantedAccess, UINT32 FileAttributes, PSECURITY_DESCRIPTOR SecurityDescriptor, UINT64 AllocationSize, PVOID* PFileContext, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS Open(FSP_FILE_SYSTEM* FileSystem, PWSTR FileName, UINT32 CreateOptions, UINT32 GrantedAccess, PVOID* PFileContext, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS Read(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PVOID Buffer, UINT64 Offset, ULONG Length, PULONG PBytesTransferred);
    static NTSTATUS Write(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PVOID Buffer, UINT64 Offset, ULONG Length, BOOLEAN WriteToEndOfFile, BOOLEAN ConstrainedIo, PULONG PBytesTransferred, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS Overwrite(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, UINT32 FileAttributes, BOOLEAN ReplaceFileAttributes, UINT64 AllocationSize, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS Flush(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS CanDelete(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PWSTR FileName);
    static VOID Cleanup(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PWSTR FileName, ULONG Flags);
    static VOID Close(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext);
    static NTSTATUS ReadDirectory(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PWSTR Pattern, PWSTR Marker, PVOID Buffer, ULONG Length, PULONG PBytesTransferred);
    static NTSTATUS SetFileSize(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, UINT64 NewSize, BOOLEAN SetAllocationSize, FSP_FSCTL_FILE_INFO* FileInfo);
    static NTSTATUS Rename(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PWSTR FileName, PWSTR NewFileName, BOOLEAN ReplaceIfExists);
    static NTSTATUS GetDirInfoByName(FSP_FILE_SYSTEM* FileSystem, PVOID FileContext, PWSTR FileName, FSP_FSCTL_DIR_INFO* DirInfo);

    FSP_FILE_SYSTEM_INTERFACE m_fspInterface = {0};
    
    bool serializeDirectory();
    bool persistDirectory(VirtualNode* complete=nullptr, bool completeAll=false);
    bool deserializeDirectory();
    bool directoryFits() const;
    NTSTATUS resizeNode(VirtualNode&, uint64_t, bool);
    bool zeroRange(const VirtualNode&, uint64_t, uint64_t);
    bool fillUnwritten(VirtualNode&);
    uint32_t m_indexSectors = 0; // index sectors on disk that may hold entries
    PSECURITY_DESCRIPTOR m_securityDescriptor = nullptr;
    bool m_dirty = false;
    bool m_ioFailed = false;
#ifdef AURACRYPT_TESTING
    friend struct VaultPersistenceTestAccess;
#endif
};
