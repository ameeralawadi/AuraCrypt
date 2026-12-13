#include "VaultCryptoEngine.h"
#include <algorithm>
#include <array>
#include <cstring>
#include <limits>
#include <winioctl.h>
extern "C" {
#include "argon2.h"
}
namespace {
constexpr uint64_t HIDDEN_HEADER = 65536;
#pragma pack(push, 1)
struct Descriptor { char magic[8]; uint32_t version; uint32_t reserved; uint64_t size; uint64_t offset; uint8_t key[64]; };
struct ProtectedHeader { uint8_t salt[64]; uint8_t nonce[12]; uint8_t tag[16]; uint8_t ciphertext[sizeof(Descriptor)]; };
struct LegacyHeader { uint8_t salt[64]; uint8_t encryptedKey[64]; uint64_t size; uint8_t reserved[264]; };
#pragma pack(pop)
bool randomBytes(void* p, size_t n) { return BCryptGenRandom(nullptr, static_cast<PUCHAR>(p), static_cast<ULONG>(n), BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0; }
bool derive(const std::string& password, const uint8_t* salt, uint8_t* out) {
    return ARGON2_OK == argon2id_hash_raw(3,65536,4,password.data(),password.size(),salt,64,out,64);
}
bool headerCrypt(ProtectedHeader& header, Descriptor& value, const std::string& password, bool encrypt) {
    std::array<uint8_t,64> kek{};
    if (!derive(password,header.salt,kek.data())) return false;
    LockedBuffer keyObject; // the header key's schedule stays out of the page file
    BCRYPT_ALG_HANDLE algorithm=nullptr; BCRYPT_KEY_HANDLE key=nullptr;
    bool ok=false;
    if (BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_AES_ALGORITHM,nullptr,0)>=0 &&
        BCryptSetProperty(algorithm,BCRYPT_CHAINING_MODE,(PUCHAR)BCRYPT_CHAIN_MODE_GCM,sizeof(BCRYPT_CHAIN_MODE_GCM),0)>=0 &&
        createLockedKey(algorithm,&key,keyObject,kek.data(),32)>=0) {
        BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO auth;
        BCRYPT_INIT_AUTH_MODE_INFO(auth);
        auth.pbNonce=header.nonce; auth.cbNonce=sizeof(header.nonce);
        auth.pbTag=header.tag; auth.cbTag=sizeof(header.tag);
        ULONG done=0;
        NTSTATUS status = encrypt ?
            BCryptEncrypt(key,(PUCHAR)&value,sizeof(value),&auth,nullptr,0,header.ciphertext,sizeof(header.ciphertext),&done,0) :
            BCryptDecrypt(key,header.ciphertext,sizeof(header.ciphertext),&auth,nullptr,0,(PUCHAR)&value,sizeof(value),&done,0);
        ok=status>=0 && done==sizeof(value);
    }
    if(key) BCryptDestroyKey(key);
    if(algorithm) BCryptCloseAlgorithmProvider(algorithm,0);
    SecureZeroMemory(kek.data(),kek.size());
    return ok;
}
bool ioAt(HANDLE file, uint64_t offset, void* data, DWORD size, bool write) {
    LARGE_INTEGER pos; pos.QuadPart=offset;
    if(!SetFilePointerEx(file,pos,nullptr,FILE_BEGIN)) return false;
    DWORD done=0;
    return (write ? WriteFile(file,data,size,&done,nullptr) : ReadFile(file,data,size,&done,nullptr)) && done==size;
}
}
VaultCryptoEngine::VaultCryptoEngine() = default;
VaultCryptoEngine::~VaultCryptoEngine() { dismountVault(); }

bool VaultCryptoEngine::setKey(const uint8_t* bytes, bool legacy) {
    if(m_key) { BCryptDestroyKey(m_key); m_key=nullptr; }
    m_keyObject.release(); // after the key handle is gone: wipe, unlock and free its schedule
    if(m_algorithm) { BCryptCloseAlgorithmProvider(m_algorithm,0); m_algorithm=nullptr; }
    if(BCryptOpenAlgorithmProvider(&m_algorithm,legacy ? BCRYPT_AES_ALGORITHM : BCRYPT_XTS_AES_ALGORITHM,nullptr,0)<0) return fail("Windows could not initialize vault encryption.");
    // Old versions silently fell back to CBC: retained solely for read-only recovery.
    if(legacy && BCryptSetProperty(m_algorithm,BCRYPT_CHAINING_MODE,(PUCHAR)BCRYPT_CHAIN_MODE_CBC,sizeof(BCRYPT_CHAIN_MODE_CBC),0)<0) return false;
    if(createLockedKey(m_algorithm,&m_key,m_keyObject,bytes,legacy ? 32 : 64)<0) return fail("Windows rejected the vault encryption key.");
    DWORD unit=SECTOR_SIZE;
    if(!legacy && BCryptSetProperty(m_key,BCRYPT_MESSAGE_BLOCK_LENGTH,(PUCHAR)&unit,sizeof(unit),0)<0) return fail("Windows could not set the vault sector size.");
    return true;
}
bool VaultCryptoEngine::createVault(const std::wstring& path, uint64_t size, bool dynamic, const std::string& primary, uint64_t hiddenSize, const std::string& hidden) {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    m_error.clear();
    const uint64_t minimum=(DIRECTORY_SECTORS+1ULL)*SECTOR_SIZE;
    if(primary.empty() || size%SECTOR_SIZE || size<HEADER_SIZE+minimum || size>INT64_MAX ||
       (hiddenSize && (hidden.empty() || hidden==primary || hiddenSize%SECTOR_SIZE || hiddenSize<minimum || hiddenSize>size-HEADER_SIZE-minimum)) ||
       (!hiddenSize && !hidden.empty())) return fail("Invalid vault size or passwords; hidden and primary passwords must differ.");
    // Refuse before touching the path: it could be on V:, whose callbacks need the m_ioMutex held here.
    if(m_isMounted) return fail("Dismount the open vault before creating another one.");
    // Never truncate or replace an existing container.
    HANDLE file=CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
    if(file==INVALID_HANDLE_VALUE) return fail("Cannot create vault. The name may already exist or the folder is not writable.");
    bool ok=true;
    // Sparse is an optimisation only: FAT32/exFAT USB drives do not support it, and the vault still works without it.
    if(dynamic) { DWORD done=0; DeviceIoControl(file,FSCTL_SET_SPARSE,nullptr,0,nullptr,0,&done,nullptr); }
    LARGE_INTEGER end; end.QuadPart=size;
    ok=ok && SetFilePointerEx(file,end,nullptr,FILE_BEGIN) && SetEndOfFile(file);
    std::vector<uint8_t> headers(HEADER_SIZE);
    ok=ok && randomBytes(headers.data(),headers.size());
    auto makeHeader=[&](uint64_t slot,uint64_t offset,uint64_t capacity,const std::string& password) {
        ProtectedHeader header{}; Descriptor descriptor{};
        memcpy(descriptor.magic,"AURAV002",8); descriptor.version=2; descriptor.size=capacity; descriptor.offset=offset;
        bool result=randomBytes(header.salt,sizeof(header.salt)) && randomBytes(header.nonce,sizeof(header.nonce)) && randomBytes(descriptor.key,sizeof(descriptor.key)) && headerCrypt(header,descriptor,password,true);
        if(result) memcpy(headers.data()+slot,&header,sizeof(header));
        // Initialize a real empty directory, rather than treating corrupt metadata as empty.
        if(result) {
            m_file=file; m_isMounted=true; m_dataOffset=offset; m_vaultSize=capacity; m_legacy=false;
            result=setKey(descriptor.key,false);
            std::vector<uint8_t> directory(DIRECTORY_SECTORS*SECTOR_SIZE,0);
            memcpy(directory.data(),"AURAFAT1",8);
            result=result && writeSectors(0,DIRECTORY_SECTORS,directory);
            m_file=INVALID_HANDLE_VALUE; m_isMounted=false;
        }
        SecureZeroMemory(&descriptor,sizeof(descriptor));
        return result;
    };
    ok=ok && makeHeader(0,HEADER_SIZE,size-HEADER_SIZE-hiddenSize,primary);
    if(ok && hiddenSize) ok=makeHeader(HIDDEN_HEADER,size-hiddenSize,hiddenSize,hidden);
    ok=ok && ioAt(file,0,headers.data(),static_cast<DWORD>(headers.size()),true) && FlushFileBuffers(file);
    CloseHandle(file);
    dismountVault();
    if(!ok) { DeleteFileW(path.c_str()); return fail("Failed to initialize encrypted vault. No existing vault was changed."); }
    return true;
}
bool VaultCryptoEngine::mountVault(const std::wstring& path, const std::string& password, const std::string& mode) {
    return openVault(path,password,mode,false);
}
bool VaultCryptoEngine::authenticateVault(const std::wstring& path, const std::string& password, const std::string& mode) {
    // The candidate is independent. Holding m_ioMutex during its file I/O would deadlock if the path
    // were served by this engine's own drive, so the lock covers only the shared error text.
    VaultCryptoEngine candidate;
    const bool ok=candidate.openVault(path,password,mode,true);
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    m_error=ok ? "" : candidate.lastError();
    return ok;
}
bool VaultCryptoEngine::openVault(const std::wstring& path, const std::string& password, const std::string& mode, bool authenticationOnly) {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    m_error.clear();
    if(mode!="auto" && mode!="primary" && mode!="hidden") return fail("Invalid volume mode.");
    if(password.empty()) return fail("Enter the vault password.");
    dismountVault();
    // Keep the final writable modern handle and authenticate it once. When
    // write access is unavailable, only legacy recovery may use the READ fallback.
    // An independent candidate probe must coexist with our active RW handle.
    m_readOnlyHandle=authenticationOnly;
    m_file=CreateFileW(path.c_str(),authenticationOnly ? GENERIC_READ : GENERIC_READ|GENERIC_WRITE,
        authenticationOnly ? FILE_SHARE_READ|FILE_SHARE_WRITE : FILE_SHARE_READ,
        nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    if(m_file==INVALID_HANDLE_VALUE && !authenticationOnly) {
        m_file=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
        m_readOnlyHandle=true;
    }
    if(m_file==INVALID_HANDLE_VALUE) {
        dismountVault();
        return fail("Cannot open vault; it may already be mounted or unavailable.");
    }
    LARGE_INTEGER length;
    if(!GetFileSizeEx(m_file,&length) || length.QuadPart<HEADER_SIZE) { dismountVault(); return fail("Vault is truncated."); }
    for(int volume=0;volume<2;++volume) {
        if((volume==0 && mode=="hidden") || (volume==1 && mode=="primary")) continue;
        uint64_t slot=volume ? HIDDEN_HEADER : 0;
        ProtectedHeader header{}; Descriptor descriptor{};
        if(!ioAt(m_file,slot,&header,sizeof(header),false)) continue;
        bool modern=headerCrypt(header,descriptor,password,false) && memcmp(descriptor.magic,"AURAV002",8)==0 && descriptor.version==2;
        bool legacy=false;
        if(!modern) {
            LegacyHeader old{}; std::array<uint8_t,64> kek{};
            if(ioAt(m_file,slot,&old,sizeof(old),false) && derive(password,old.salt,kek.data())) {
                legacy=true;
                for(int i=0;i<8;++i) if((old.reserved[i]^kek[i])!="AURAMAGI"[i]) legacy=false;
                if(legacy) {
                    for(int i=0;i<64;++i) descriptor.key[i]=old.encryptedKey[i]^kek[i];
                    auto p=reinterpret_cast<uint8_t*>(&old.size);
                    for(int i=0;i<8;++i) p[i]^=kek[i+8];
                    descriptor.size=old.size; descriptor.offset=volume ? length.QuadPart-old.size : HEADER_SIZE;
                }
            }
            SecureZeroMemory(kek.data(),kek.size());
        }
        if(!modern && !legacy) { SecureZeroMemory(&descriptor,sizeof(descriptor)); continue; }
        const uint64_t total=static_cast<uint64_t>(length.QuadPart);
        bool valid=descriptor.offset>=HEADER_SIZE && descriptor.offset<=total && descriptor.size<=total-descriptor.offset && descriptor.size>=SECTOR_SIZE*(legacy ? 11ULL : DIRECTORY_SECTORS+1ULL) && descriptor.size%SECTOR_SIZE==0;
        if(valid && modern && m_readOnlyHandle && !authenticationOnly) {
            SecureZeroMemory(&descriptor,sizeof(descriptor));
            dismountVault();
            return fail("This modern vault requires write access. Read-only recovery is supported for legacy vaults only.");
        }
        if(valid && setKey(descriptor.key,legacy)) {
            m_vaultSize=descriptor.size; m_dataOffset=descriptor.offset; m_isMounted=true; m_isHiddenMounted=volume!=0; m_legacy=legacy;
            SecureZeroMemory(&descriptor,sizeof(descriptor));
            return true;
        }
        SecureZeroMemory(&descriptor,sizeof(descriptor));
    }
    dismountVault();
    return fail("Wrong password, wrong volume selection, or a damaged vault header.");
}
void VaultCryptoEngine::dismountVault() {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    if(m_key) { BCryptDestroyKey(m_key); m_key=nullptr; }
    m_keyObject.release(); // after the key handle is gone: wipe, unlock and free its schedule
    if(m_algorithm) { BCryptCloseAlgorithmProvider(m_algorithm,0); m_algorithm=nullptr; }
    if(m_file!=INVALID_HANDLE_VALUE) { if(!isReadOnly()) FlushFileBuffers(m_file); CloseHandle(m_file); m_file=INVALID_HANDLE_VALUE; }
    m_isMounted=false; m_isHiddenMounted=false; m_vaultSize=0; m_legacy=false; m_readOnlyHandle=false;
}
bool VaultCryptoEngine::crypt(uint64_t start,std::vector<uint8_t>& buffer,bool encrypt) {
    if(!m_isMounted || !m_key || buffer.size()%SECTOR_SIZE) return false;
    for(size_t offset=0;offset<buffer.size();offset+=SECTOR_SIZE) {
        uint8_t iv[16]={}; uint64_t sector=start+offset/SECTOR_SIZE; memcpy(iv,&sector,sizeof(sector)); ULONG done=0;
        NTSTATUS status=encrypt ? BCryptEncrypt(m_key,buffer.data()+offset,SECTOR_SIZE,nullptr,iv,m_legacy ? 16 : 8,buffer.data()+offset,SECTOR_SIZE,&done,0) : BCryptDecrypt(m_key,buffer.data()+offset,SECTOR_SIZE,nullptr,iv,m_legacy ? 16 : 8,buffer.data()+offset,SECTOR_SIZE,&done,0);
        if(status<0 || done!=SECTOR_SIZE) return fail("Vault sector encryption failed.");
    }
    return true;
}
bool VaultCryptoEngine::readSectors(uint64_t start,uint32_t count,std::vector<uint8_t>& out) {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    uint64_t size=uint64_t(count)*SECTOR_SIZE;
    if(!m_isMounted || start>m_vaultSize/SECTOR_SIZE || count>m_vaultSize/SECTOR_SIZE-start || size>MAXDWORD) return fail("Read exceeds volume capacity.");
#ifdef AURACRYPT_TESTING
    m_testSectorsRead+=count;
#endif
    out.resize(static_cast<size_t>(size));
    return !count || (ioAt(m_file,m_dataOffset+start*SECTOR_SIZE,out.data(),static_cast<DWORD>(size),false) && crypt(start,out,false));
}
bool VaultCryptoEngine::writeSectors(uint64_t start,uint32_t count,const std::vector<uint8_t>& in) {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
    uint64_t size=uint64_t(count)*SECTOR_SIZE;
    if(!m_isMounted || isReadOnly() || start>m_vaultSize/SECTOR_SIZE || count>m_vaultSize/SECTOR_SIZE-start || size>MAXDWORD || in.size()<size) return fail("Write exceeds volume capacity or volume is read-only.");
#ifdef AURACRYPT_TESTING
    if(m_testWriteFailures) { --m_testWriteFailures; return fail("Injected test write failure."); }
    if(m_testFailDataWrites && start>=DIRECTORY_SECTORS) return fail("Injected test data write failure.");
    m_testSectorsWritten+=count;
#endif
    std::vector<uint8_t> buffer(in.begin(),in.begin()+static_cast<size_t>(size));
    WipeGuard wipe{buffer}; // plaintext until crypt finishes; a failure part way would leave some behind
    return !count || (crypt(start,buffer,true) && ioAt(m_file,m_dataOffset+start*SECTOR_SIZE,buffer.data(),static_cast<DWORD>(size),true));
}
bool VaultCryptoEngine::flush() {
    std::lock_guard<std::recursive_mutex> lock(m_ioMutex);
#ifdef AURACRYPT_TESTING
    if(m_testFlushFailures) { --m_testFlushFailures; return fail("Injected test flush failure."); }
#endif
    return m_file!=INVALID_HANDLE_VALUE && (isReadOnly() || FlushFileBuffers(m_file));
}
