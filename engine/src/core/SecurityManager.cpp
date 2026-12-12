#include "SecurityManager.h"
#include <windows.h>
#include <dpapi.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <array>
#include <atomic>
#include <algorithm>
#include <cstring>
#include <stdexcept>
#include "LockedMemory.h"

#pragma comment(lib,"Crypt32.lib")
namespace fs=std::filesystem;
namespace {
const wchar_t* KEY_NAME=L".AuraCrypt_master.key";
const wchar_t* TXN_NAME=L".AuraCrypt_master.transaction";
constexpr size_t MAX_KEY_BLOB=65536;
constexpr DWORD LEASE_TIMEOUT_MS=15000;
struct Handle {
    HANDLE value=INVALID_HANDLE_VALUE;
    explicit Handle(HANDLE handle=INVALID_HANDLE_VALUE):value(handle){}
    ~Handle(){if(value!=INVALID_HANDLE_VALUE&&value!=nullptr)CloseHandle(value);}
    Handle(const Handle&)=delete; Handle& operator=(const Handle&)=delete;
};
struct Wipe {
    std::vector<unsigned char>& value;
    ~Wipe(){if(!value.empty())SecureZeroMemory(value.data(),value.size());}
};
struct WipeString {
    std::string& value;
    ~WipeString(){if(!value.empty())SecureZeroMemory(value.data(),value.size());}
};
struct Cng {
    BCRYPT_ALG_HANDLE algorithm=nullptr; BCRYPT_KEY_HANDLE key=nullptr;
    ~Cng(){if(key)BCryptDestroyKey(key);if(algorithm)BCryptCloseAlgorithmProvider(algorithm,0);}
};
void checked(NTSTATUS status){if(status<0)throw std::runtime_error("Windows cryptography operation failed.");}
bool pathExists(const fs::path& path){
    DWORD attributes=GetFileAttributesW(path.c_str());
    if(attributes!=INVALID_FILE_ATTRIBUTES)return true;
    DWORD error=GetLastError();
    if(error==ERROR_FILE_NOT_FOUND||error==ERROR_PATH_NOT_FOUND)return false;
    throw std::runtime_error("Could not inspect the file-key store. Check its permissions.");
}
std::vector<unsigned char> readFile(const fs::path& path,size_t maximum=MAX_KEY_BLOB){
    Handle file(CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    BY_HANDLE_FILE_INFORMATION info{};LARGE_INTEGER length{};
    if(file.value==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(file.value,&info)||
       (info.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT))||
       !GetFileSizeEx(file.value,&length)||length.QuadPart<=0||static_cast<uint64_t>(length.QuadPart)>maximum)
        throw std::runtime_error("Could not read a complete, regular file-key record.");
    std::vector<unsigned char> bytes(static_cast<size_t>(length.QuadPart));DWORD done=0;
    if(!ReadFile(file.value,bytes.data(),static_cast<DWORD>(bytes.size()),&done,nullptr)||done!=bytes.size())
        throw std::runtime_error("Could not read the complete file-key record.");
    return bytes;
}
std::atomic<uint64_t> sequence{0};
fs::path stageFile(const fs::path& target,const std::vector<unsigned char>& bytes){
    fs::path stage=target.wstring()+L".staged-"+std::to_wstring(GetCurrentProcessId())+L"-"+
                   std::to_wstring(GetTickCount64())+L"-"+std::to_wstring(++sequence);
    bool complete=false;
    {
        Handle file(CreateFileW(stage.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,
                                FILE_ATTRIBUTE_NORMAL|FILE_FLAG_WRITE_THROUGH,nullptr));
        DWORD done=0;
        complete=file.value!=INVALID_HANDLE_VALUE&&bytes.size()<=MAXDWORD&&
                 WriteFile(file.value,bytes.data(),static_cast<DWORD>(bytes.size()),&done,nullptr)&&
                 done==bytes.size()&&FlushFileBuffers(file.value);
    }
    if(!complete){DeleteFileW(stage.c_str());throw std::runtime_error("Could not durably stage the file-key transaction.");}
    return stage;
}
void publish(const fs::path& path,const std::vector<unsigned char>& bytes,bool replace){
    auto staged=stageFile(path,bytes);
    if(!MoveFileExW(staged.c_str(),path.c_str(),MOVEFILE_WRITE_THROUGH|(replace?MOVEFILE_REPLACE_EXISTING:0))){
        DeleteFileW(staged.c_str());throw std::runtime_error("Could not publish the file-key transaction. No existing record was truncated.");
    }
}
#pragma pack(push,1)
struct TransactionHeader {char magic[8];uint32_t oldSize,newSize;uint8_t oldPolicy,newPolicy;uint8_t reserved[6];};
#pragma pack(pop)
struct Transaction {bool oldPolicy=false,newPolicy=false;std::vector<unsigned char> oldRecord,newRecord;};
std::vector<unsigned char> encode(const Transaction& value){
    TransactionHeader header{};memcpy(header.magic,"AURAKTX1",8);
    header.oldSize=static_cast<uint32_t>(value.oldRecord.size());header.newSize=static_cast<uint32_t>(value.newRecord.size());
    header.oldPolicy=value.oldPolicy;header.newPolicy=value.newPolicy;
    std::vector<unsigned char> bytes(sizeof(header));memcpy(bytes.data(),&header,sizeof(header));
    bytes.insert(bytes.end(),value.oldRecord.begin(),value.oldRecord.end());
    bytes.insert(bytes.end(),value.newRecord.begin(),value.newRecord.end());return bytes;
}
Transaction decode(const std::vector<unsigned char>& bytes){
    if(bytes.size()<sizeof(TransactionHeader))throw std::runtime_error("The key recovery transaction is incomplete; keep it and restore from a backup.");
    TransactionHeader header{};memcpy(&header,bytes.data(),sizeof(header));
    if(memcmp(header.magic,"AURAKTX1",8)||header.oldSize>MAX_KEY_BLOB||!header.newSize||header.newSize>MAX_KEY_BLOB||
       header.oldPolicy>1||header.newPolicy>1||bytes.size()!=sizeof(header)+static_cast<size_t>(header.oldSize)+header.newSize)
        throw std::runtime_error("The key recovery transaction is invalid; no key or policy was changed.");
    Transaction value;value.oldPolicy=header.oldPolicy!=0;value.newPolicy=header.newPolicy!=0;
    value.oldRecord.assign(bytes.begin()+sizeof(header),bytes.begin()+sizeof(header)+header.oldSize);
    value.newRecord.assign(bytes.begin()+sizeof(header)+header.oldSize,bytes.end());return value;
}
}

// A lease covers the whole SecurityManager lifetime, including a native --file-job-v2.
// Windows releases the lock if the process exits. All cooperating key operations use it.
struct SecurityManager::KeyStoreLease {
    Handle file;OVERLAPPED overlap{};
    explicit KeyStoreLease(const fs::path& directory):file(CreateFileW((directory/L".AuraCrypt_master.lock").c_str(),
        GENERIC_READ|GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,nullptr)){
        BY_HANDLE_FILE_INFORMATION info{};
        if(file.value==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(file.value,&info)||
           (info.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)))
            throw std::runtime_error("Could not open the file-key lock. Check the key folder permissions.");
        auto started=GetTickCount64();
        while(!LockFileEx(file.value,LOCKFILE_EXCLUSIVE_LOCK|LOCKFILE_FAIL_IMMEDIATELY,0,1,0,&overlap)){
            DWORD error=GetLastError();
            if(error!=ERROR_LOCK_VIOLATION)
                throw std::runtime_error("Could not acquire the file-key lock.");
            if(GetTickCount64()-started>=LEASE_TIMEOUT_MS)
                throw std::runtime_error("Another file or key operation is using the file key. Wait for it to finish and try again.");
            Sleep(25);
        }
    }
    ~KeyStoreLease(){UnlockFileEx(file.value,0,1,0,&overlap);}
};

SecurityManager::SecurityManager(){
    wchar_t isolated[32768];SetLastError(ERROR_SUCCESS);
    DWORD count=GetEnvironmentVariableW(L"AURACRYPT_FILE_KEY_DIR",isolated,32768);
    DWORD envError=GetLastError();
    if(count){if(count>=32768)throw std::runtime_error("The isolated key directory is too long.");appDir=isolated;m_isolated=true;if(!appDir.is_absolute())throw std::runtime_error("The isolated key directory must be absolute.");}
    else if(envError!=ERROR_ENVVAR_NOT_FOUND)throw std::runtime_error("An isolated key directory was specified but is empty.");
    else {wchar_t appData[MAX_PATH];if(SUCCEEDED(SHGetFolderPathW(nullptr,CSIDL_APPDATA,nullptr,0,appData)))appDir=fs::path(appData)/L"AuraCryptEncryption";else appDir=fs::current_path()/L"AuraCryptEncryption";}
    fs::create_directories(appDir);
    m_lease=std::make_unique<KeyStoreLease>(appDir);
    recoverTransaction(false);
}
SecurityManager::~SecurityManager(){wipeKey(masterKey);}
bool SecurityManager::testFault(const char* point) const {
#ifdef AURACRYPT_SECURITY_TESTING
    if(!m_isolated||!pathExists(appDir/L".allow-security-faults"))return false;
    char selected[128];DWORD count=GetEnvironmentVariableA("AURACRYPT_TEST_KEY_FAULT",selected,sizeof(selected));
    return count>0&&count<sizeof(selected)&&std::string(selected,count)==point;
#else
    (void)point;return false;
#endif
}
bool SecurityManager::readPinPolicy() const {
    if(m_isolated)return pathExists(appDir/L".pin-enabled");
    HKEY key=nullptr;LONG result=RegOpenKeyExW(HKEY_CURRENT_USER,L"Software\\AuraCrypt\\AuraCryptEncryption",0,KEY_QUERY_VALUE,&key);
    if(result==ERROR_FILE_NOT_FOUND)return false;
    if(result!=ERROR_SUCCESS)throw std::runtime_error("Could not read the desktop PIN policy.");
    DWORD value=0,length=sizeof(value),type=0;
    result=RegQueryValueExW(key,L"RequirePIN",nullptr,&type,reinterpret_cast<BYTE*>(&value),&length);RegCloseKey(key);
    if(result==ERROR_FILE_NOT_FOUND)return false;
    if(result!=ERROR_SUCCESS||type!=REG_DWORD||length!=sizeof(value))throw std::runtime_error("Could not read a valid desktop PIN policy.");
    return value!=0;
}
bool SecurityManager::writePinPolicy(bool enabled) const {
    if(readPinPolicy()==enabled)return true;
    if(testFault("policy"))return false;
    if(m_isolated){
        auto marker=appDir/L".pin-enabled";
        if(enabled){publish(marker,std::vector<unsigned char>{'1'},true);}
        else if(!DeleteFileW(marker.c_str())&&GetLastError()!=ERROR_FILE_NOT_FOUND)return false;
        return readPinPolicy()==enabled;
    }
    HKEY key=nullptr;
    if(RegCreateKeyExW(HKEY_CURRENT_USER,L"Software\\AuraCrypt\\AuraCryptEncryption",0,nullptr,0,KEY_SET_VALUE|KEY_QUERY_VALUE,nullptr,&key,nullptr)!=ERROR_SUCCESS)return false;
    DWORD value=enabled?1:0;LONG result=RegSetValueExW(key,L"RequirePIN",0,REG_DWORD,reinterpret_cast<const BYTE*>(&value),sizeof(value));
    if(result==ERROR_SUCCESS)result=RegFlushKey(key);RegCloseKey(key);
    return result==ERROR_SUCCESS&&readPinPolicy()==enabled;
}
void SecurityManager::recoverTransaction(bool requireCleanup) const {
    auto journal=appDir/TXN_NAME;if(!pathExists(journal))return;
    auto transaction=decode(readFile(journal,2*MAX_KEY_BLOB+sizeof(TransactionHeader)));
    auto target=appDir/KEY_NAME;std::vector<unsigned char> current;if(pathExists(target))current=readFile(target);
    bool policy;
    if(current==transaction.newRecord)policy=transaction.newPolicy;
    else if(current==transaction.oldRecord)policy=transaction.oldPolicy;
    else throw std::runtime_error("The file key differs from its pending recovery transaction. Keep both records and restore from a known backup.");
    if(!writePinPolicy(policy))throw std::runtime_error("The file-key PIN policy needs recovery. No key was discarded; check permissions and try again.");
    if((testFault("cleanup")||!DeleteFileW(journal.c_str()))&&requireCleanup)
        throw std::runtime_error("The completed file-key transaction could not be cleared. Check the key folder permissions before replacing a key.");
}
bool SecurityManager::isFirstRun() const {std::lock_guard<std::recursive_mutex> guard(m_mutex);recoverTransaction(false);return !pathExists(appDir/KEY_NAME);}
bool SecurityManager::isPinEnabled() const {std::lock_guard<std::recursive_mutex> guard(m_mutex);recoverTransaction(false);return readPinPolicy();}
bool SecurityManager::setPinEnabled(bool enabled){
    std::lock_guard<std::recursive_mutex> guard(m_mutex);
    try {recoverTransaction(false);if(pathExists(appDir/KEY_NAME)&&readPinPolicy()!=enabled){m_error="Change the PIN and its wrapping record together through updatePin.";return false;}if(!writePinPolicy(enabled))throw std::runtime_error("Could not update the desktop PIN policy.");return true;}
    catch(const std::exception& error){m_error=error.what();return false;}
}
std::vector<unsigned char> SecurityManager::deriveKEK(const std::vector<unsigned char>& salt,const std::string& pin) const {
    std::string secret="AuraCrypt_DESKTOP_V1_"+pin;WipeString wipe{secret};std::vector<unsigned char> key(32);Cng cng;
    checked(BCryptOpenAlgorithmProvider(&cng.algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,BCRYPT_ALG_HANDLE_HMAC_FLAG));
    checked(BCryptDeriveKeyPBKDF2(cng.algorithm,reinterpret_cast<PUCHAR>(secret.data()),static_cast<ULONG>(secret.size()),
        const_cast<PUCHAR>(salt.data()),static_cast<ULONG>(salt.size()),600000,key.data(),static_cast<ULONG>(key.size()),0));return key;
}
bool SecurityManager::protectData(const std::vector<unsigned char>& plain,std::vector<unsigned char>& cipher) const {
    DATA_BLOB in{static_cast<DWORD>(plain.size()),const_cast<BYTE*>(plain.data())},out{};
    if(!CryptProtectData(&in,L"AuraCrypt Key",nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out))return false;
    cipher.assign(out.pbData,out.pbData+out.cbData);LocalFree(out.pbData);return true;
}
bool SecurityManager::unprotectData(const std::vector<unsigned char>& cipher,std::vector<unsigned char>& plain) const {
    DATA_BLOB in{static_cast<DWORD>(cipher.size()),const_cast<BYTE*>(cipher.data())},out{};
    if(!CryptUnprotectData(&in,nullptr,nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out))return false;
    plain.assign(out.pbData,out.pbData+out.cbData);SecureZeroMemory(out.pbData,out.cbData);LocalFree(out.pbData);return true;
}
std::vector<unsigned char> SecurityManager::makeWrappedRecord(const std::vector<unsigned char>& key,const std::string& pin) const {
    if(key.size()!=32)throw std::runtime_error("No valid file key is loaded.");
    std::vector<unsigned char> salt(16),nonce(12),tag(16),cipher(32);
    checked(BCryptGenRandom(nullptr,salt.data(),16,BCRYPT_USE_SYSTEM_PREFERRED_RNG));
    checked(BCryptGenRandom(nullptr,nonce.data(),12,BCRYPT_USE_SYSTEM_PREFERRED_RNG));
    auto kek=deriveKEK(salt,pin);Wipe wipe{kek};Cng cng;
    checked(BCryptOpenAlgorithmProvider(&cng.algorithm,BCRYPT_AES_ALGORITHM,nullptr,0));
    checked(BCryptSetProperty(cng.algorithm,BCRYPT_CHAINING_MODE,(PUCHAR)BCRYPT_CHAIN_MODE_GCM,sizeof(BCRYPT_CHAIN_MODE_GCM),0));
    checked(BCryptGenerateSymmetricKey(cng.algorithm,&cng.key,nullptr,0,kek.data(),32,0));
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO auth;BCRYPT_INIT_AUTH_MODE_INFO(auth);auth.pbNonce=nonce.data();auth.cbNonce=12;auth.pbTag=tag.data();auth.cbTag=16;ULONG done=0;
    checked(BCryptEncrypt(cng.key,const_cast<PUCHAR>(key.data()),32,&auth,nullptr,0,cipher.data(),32,&done,0));
    if(done!=32)throw std::runtime_error("The wrapped file key is incomplete.");
    std::vector<unsigned char> record;record.insert(record.end(),salt.begin(),salt.end());record.insert(record.end(),nonce.begin(),nonce.end());record.insert(record.end(),cipher.begin(),cipher.end());record.insert(record.end(),tag.begin(),tag.end());return record;
}
bool SecurityManager::unwrapRecord(const std::vector<unsigned char>& record,const std::string& pin,std::vector<unsigned char>& key) const {
    if(record.size()!=76)return false;
    std::vector<unsigned char> salt(record.begin(),record.begin()+16);auto kek=deriveKEK(salt,pin);Wipe wipe{kek};Cng cng;
    checked(BCryptOpenAlgorithmProvider(&cng.algorithm,BCRYPT_AES_ALGORITHM,nullptr,0));
    checked(BCryptSetProperty(cng.algorithm,BCRYPT_CHAINING_MODE,(PUCHAR)BCRYPT_CHAIN_MODE_GCM,sizeof(BCRYPT_CHAIN_MODE_GCM),0));
    checked(BCryptGenerateSymmetricKey(cng.algorithm,&cng.key,nullptr,0,kek.data(),32,0));
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO auth;BCRYPT_INIT_AUTH_MODE_INFO(auth);auth.pbNonce=const_cast<PUCHAR>(record.data()+16);auth.cbNonce=12;auth.pbTag=const_cast<PUCHAR>(record.data()+60);auth.cbTag=16;key.resize(32);ULONG done=0;
    auto status=BCryptDecrypt(cng.key,const_cast<PUCHAR>(record.data()+28),32,&auth,nullptr,0,key.data(),32,&done,0);
    if(status<0||done!=32){SecureZeroMemory(key.data(),key.size());key.clear();return false;}return true;
}
bool SecurityManager::commitRecord(const std::vector<unsigned char>& record,bool pinEnabled,bool exclusiveCreate){
    recoverTransaction(true);auto target=appDir/KEY_NAME;Transaction transaction;transaction.oldPolicy=readPinPolicy();transaction.newPolicy=pinEnabled;transaction.newRecord=record;
    if(pathExists(target))transaction.oldRecord=readFile(target);
    if(exclusiveCreate&&!transaction.oldRecord.empty())throw std::runtime_error("A file key was created by another operation. Reload it instead of replacing it.");
    if(!transaction.oldRecord.empty()){
        auto archive=target.wstring()+L".previous-"+std::to_wstring(GetTickCount64())+L"-"+std::to_wstring(GetCurrentProcessId())+L"-"+std::to_wstring(++sequence);
        publish(archive,transaction.oldRecord,false);
    }
    // Only DPAPI-protected bytes and boolean policy values are journaled. The 76-byte wrapping format is unchanged.
    auto journal=appDir/TXN_NAME;publish(journal,encode(transaction),false);
    try {
        if(!writePinPolicy(pinEnabled))throw std::runtime_error("Could not update the desktop PIN policy; the current key was not replaced.");
#ifdef AURACRYPT_SECURITY_TESTING
        if(testFault("crash-after-policy"))TerminateProcess(GetCurrentProcess(),91);
#endif
        if(testFault("commit"))throw std::runtime_error("Could not publish the restored file key; the current key was not replaced.");
        publish(target,record,!exclusiveCreate);
#ifdef AURACRYPT_SECURITY_TESTING
        if(testFault("crash-after-commit"))TerminateProcess(GetCurrentProcess(),92);
#endif
    } catch(...) {
        try {recoverTransaction(true);}catch(const std::exception&){m_error="The key transaction is pending recovery. Current and previous protected records were retained; retry after fixing permissions.";throw std::runtime_error(m_error);}
        throw;
    }
    // A committed key/policy stays usable even if completed-journal cleanup is temporarily blocked.
    recoverTransaction(false);m_loadedRecord=record;return true;
}
std::tuple<bool,std::string> SecurityManager::initializeKey(const std::string& pin){
    std::lock_guard<std::recursive_mutex> guard(m_mutex);m_error.clear();
    try {
        recoverTransaction(false);bool policy=readPinPolicy();std::string actual=(pin.empty()&&!policy)?"NOPIN_MODE":pin;WipeString wipePin{actual};auto target=appDir/KEY_NAME;
        if(pathExists(target)){
            auto protectedRecord=readFile(target);std::vector<unsigned char> record;Wipe wipeRecord{record};std::vector<unsigned char> loaded;Wipe wipeLoaded{loaded};
            if(!unprotectData(protectedRecord,record))throw std::runtime_error("This Windows account cannot unlock the file key.");
            if(!unwrapRecord(record,actual,loaded))throw std::runtime_error("The desktop PIN is incorrect or the file-key record is damaged.");
            masterKey=loaded;lockKeyPages(masterKey);m_loadedRecord=std::move(protectedRecord);return {true,"Key successfully loaded."};
        }
        if(policy&&pin.empty())throw std::runtime_error("Enter the configured desktop PIN before creating a key.");
        if(!policy&&!pin.empty())throw std::runtime_error("No desktop PIN is configured. Leave the PIN blank.");
        std::vector<unsigned char> generated(32);Wipe wipeGenerated{generated};checked(BCryptGenRandom(nullptr,generated.data(),32,BCRYPT_USE_SYSTEM_PREFERRED_RNG));
        auto record=makeWrappedRecord(generated,actual);Wipe wipeRecord{record};std::vector<unsigned char> protectedRecord;
        if(!protectData(record,protectedRecord))throw std::runtime_error("Could not protect the file key for this Windows account.");
        commitRecord(protectedRecord,policy,true);masterKey=generated;lockKeyPages(masterKey);return {true,"New file key created and protected by Windows."};
    }catch(const std::exception& error){m_error=error.what();return {false,m_error};}
}
bool SecurityManager::updatePin(const std::string& newPin){
    std::lock_guard<std::recursive_mutex> guard(m_mutex);m_error.clear();
    try {recoverTransaction(false);if(masterKey.size()!=32||readFile(appDir/KEY_NAME)!=m_loadedRecord)throw std::runtime_error("The loaded key is stale. Verify the current file key before changing its PIN.");
        auto record=makeWrappedRecord(masterKey,newPin.empty()?"NOPIN_MODE":newPin);Wipe wipeRecord{record};std::vector<unsigned char> protectedRecord;
        if(!protectData(record,protectedRecord))throw std::runtime_error("Could not protect the updated file key.");
        return commitRecord(protectedRecord,!newPin.empty(),false);
    }catch(const std::exception& error){m_error=error.what();return false;}
}
std::vector<unsigned char> SecurityManager::getMasterKey() const {std::lock_guard<std::recursive_mutex> guard(m_mutex);return masterKey;}
bool SecurityManager::exportKeyRecord(std::vector<unsigned char>& output) const {
    std::lock_guard<std::recursive_mutex> guard(m_mutex);m_error.clear();
    try {recoverTransaction(false);auto current=readFile(appDir/KEY_NAME);if(masterKey.size()!=32||current!=m_loadedRecord)throw std::runtime_error("The loaded key changed. Verify it again before exporting.");
        std::vector<unsigned char> record;Wipe wipeRecord{record};if(!unprotectData(current,record)||record.size()!=76)throw std::runtime_error("Could not unlock the file-key backup record.");
        output=record;return true;
    }catch(const std::exception& error){m_error=error.what();return false;}
}
bool SecurityManager::exportKey(const fs::path& destination) const {
    std::vector<unsigned char> record;Wipe wipeRecord{record};
    if(!exportKeyRecord(record))return false;
    std::lock_guard<std::recursive_mutex> guard(m_mutex);
    try {publish(destination,record,false);return true;}catch(const std::exception& error){m_error=error.what();return false;}
}
bool SecurityManager::importKey(const fs::path& source,const std::string& pin){
    std::vector<unsigned char> record;Wipe wipeRecord{record};
    {
        std::lock_guard<std::recursive_mutex> guard(m_mutex);m_error.clear();
        try {record=readFile(source,76);}catch(const std::exception& error){m_error=error.what();return false;}
    }
    return importKeyRecord(record,pin);
}
bool SecurityManager::importKeyRecord(const std::vector<unsigned char>& source,const std::string& pin){
    std::lock_guard<std::recursive_mutex> guard(m_mutex);m_error.clear();
    try {recoverTransaction(false);if(source.size()!=76)throw std::runtime_error("The key backup is incomplete or damaged. The current key was not replaced.");
        std::vector<unsigned char> record(source);Wipe wipeRecord{record};std::vector<unsigned char> loaded;Wipe wipeLoaded{loaded};
        std::string actual=pin.empty()?"NOPIN_MODE":pin;WipeString wipeActual{actual};
        if(!unwrapRecord(record,actual,loaded))throw std::runtime_error("The original desktop PIN is wrong or the backup record is damaged. The current key was not replaced.");
        std::vector<unsigned char> protectedRecord;if(!protectData(record,protectedRecord))throw std::runtime_error("Could not protect the restored key for this Windows account.");
        commitRecord(protectedRecord,!pin.empty(),false);masterKey=loaded;lockKeyPages(masterKey);return true;
    }catch(const std::exception& error){m_error=error.what();return false;}
}
