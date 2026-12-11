#include "AppController.h"
#include "SafetyFilters.h"
#include <iostream>
#include <sstream>
#include <filesystem>
#include <fstream>

// Platform-specific helpers
#ifdef _WIN32
#include <windows.h>
#include <shlobj.h>
#endif

// ---------- Utility Helpers ----------

std::wstring AppController::toWide(const std::string& s) {
    if (s.empty()) return L"";
    int size = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), NULL, 0);
    std::wstring wide(size, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &wide[0], size);
    return wide;
}

namespace {
std::string jsonString(const std::string& value) {
    std::string out="\"";
    const char hex[]="0123456789abcdef";
    for(unsigned char c:value) {
        if(c=='"' || c=='\\') { out+='\\'; out+=c; }
        else if(c<32) { out+="\\u00"; out+=hex[c>>4]; out+=hex[c&15]; }
        else out+=c;
    }
    return out+'"';
}
// Vault passwords arrive in these strings; overwrite them on every return path once the command is handled.
struct WipeOnExit {
    std::vector<std::string*> values;
    ~WipeOnExit() { for (auto* value : values) if (!value->empty()) SecureZeroMemory(value->data(), value->size()); }
};
// The open vault is served by this process, so a vault file stored inside it would be read through V:'s
// own callbacks. Volumes are compared, not letters, so subst drives, mount points and \\?\ paths count too.
std::wstring finalVolumePath(const std::wstring& path) {
    HANDLE file=CreateFileW(path.c_str(),0,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);
    if(file==INVALID_HANDLE_VALUE) return L"";
    std::vector<wchar_t> buffer(32768);
    const DWORD length=GetFinalPathNameByHandleW(file,buffer.data(),static_cast<DWORD>(buffer.size()),FILE_NAME_NORMALIZED|VOLUME_NAME_NT);
    CloseHandle(file);
    return length && length<buffer.size() ? std::wstring(buffer.data(),length) : L"";
}
bool storedOnDrive(const std::wstring& path,const std::wstring& root) {
    std::wstring volume=finalVolumePath(root);
    if(volume.empty()) return _wcsnicmp(path.c_str(),root.c_str(),2)==0;
    if(volume.back()!=L'\\') volume+=L'\\';
    const std::wstring target=finalVolumePath(path);
    return target.size()>=volume.size() && _wcsnicmp(target.c_str(),volume.c_str(),volume.size())==0;
}
struct WipePartsOnExit {
    std::vector<std::string>& parts;
    ~WipePartsOnExit() { for (auto& part : parts) if (!part.empty()) SecureZeroMemory(part.data(), part.size()); }
};
std::vector<std::string> commandParts(const std::string& command) {
    std::vector<std::string> parts; size_t start=0;
    // Sized up front: a reallocation would leave unwiped copies of short (inline) passwords behind.
    size_t fields=1; for(char c:command) if(c=='|') ++fields; parts.reserve(fields);
    while(true) { auto end=command.find('|',start); parts.push_back(command.substr(start,end-start)); if(end==std::string::npos) break; start=end+1; }
    bool encoded=parts[0].find("_v2")!=std::string::npos;
    auto hex=[](char c)->int { if(c>='0'&&c<='9') return c-'0'; if(c>='A'&&c<='F') return c-'A'+10; if(c>='a'&&c<='f') return c-'a'+10; return -1; };
    std::string decoded;
    try {
        if(encoded) for(size_t i=1;i<parts.size();++i) {
            decoded.clear(); decoded.reserve(parts[i].size());
            for(size_t j=0;j<parts[i].size();++j) {
                if(parts[i][j]=='%') {
                    if(j+2>=parts[i].size() || hex(parts[i][j+1])<0 || hex(parts[i][j+2])<0) throw std::runtime_error("Invalid command encoding");
                    char c=static_cast<char>(hex(parts[i][j+1])*16+hex(parts[i][j+2])); if(!c) throw std::runtime_error("Null characters are not allowed"); decoded+=c; j+=2;
                } else decoded+=parts[i][j];
            }
            parts[i].swap(decoded);
            if(!decoded.empty()) SecureZeroMemory(decoded.data(),decoded.size()); // the encoded form held the secret too
        }
    } catch(...) {
        if(!decoded.empty()) SecureZeroMemory(decoded.data(),decoded.size());
        for(auto& part:parts) if(!part.empty()) SecureZeroMemory(part.data(),part.size());
        throw;
    }
    return parts;
}
uint64_t boundedNumber(const std::string& value,uint64_t maximum) {
    if(value.empty() || value.find_first_not_of("0123456789")!=std::string::npos) throw std::runtime_error("Invalid numeric size");
    auto number=std::stoull(value); if(!number || number>maximum) throw std::runtime_error("Size is out of range"); return number;
}
}
void AppController::sendJson(const std::string& action,bool success,const std::string& message) {
    auto statistics=m_virtualDrive ? m_virtualDrive->statistics() : std::pair<uint64_t,uint64_t>{0,0};
    std::cout << "{\"action\":"<<jsonString(action)<<",\"success\":"<<(success?"true":"false")<<",\"message\":"<<jsonString(message)
        <<",\"mountedPath\":"<<jsonString(m_mountedPath)<<",\"mountedMode\":"<<jsonString(m_mountedMode)
        <<",\"recoveryPending\":"<<((m_virtualDrive && m_virtualDrive->recoveryPending())?"true":"false")
        <<",\"readOnly\":"<<(m_vaultEngine.isReadOnly()?"true":"false")<<",\"volumeSizeBytes\":"<<m_vaultEngine.getVaultSize()<<",\"usedBytes\":"<<statistics.first<<",\"fileCount\":"<<statistics.second<<"}"<<std::endl;
}

static const char* const UNFINISHED_FILES="Vault paused: the disk holding this vault is full or failing, so a file that was still being copied is incomplete. Free some space and retry Close, or retry Close now to keep only the part that was written.";

// ---------- Constructor / Destructor ----------

AppController::AppController(SecurityManager* securityManager) 
    : m_securityManager(securityManager), m_engine(nullptr) {
    
    auto masterKey = m_securityManager ? m_securityManager->getMasterKey() : std::vector<unsigned char>{};
    if (!masterKey.empty()) {
        m_engine = new CryptoEngine(masterKey);
        SecureZeroMemory(masterKey.data(), masterKey.size()); // the engine holds its own locked copy
        m_engine->onProgress = [this](int current, int total, const std::string& fileName) {
            this->onCryptoProgress(current, total, fileName);
        };
        m_engine->onLog = [this](const std::string& message) {
            this->onCryptoLog(message);
        };
        m_engine->onFinished = [this](bool success, const std::string& message) {
            this->onCryptoFinished(success, message);
        };
    }
    updateDashboardCounters();
}

AppController::~AppController() {
    // main normally obtains a successful prepareShutdown acknowledgement first.
    // Unexpected destruction must not release the only recoverable directory copy.
    while(!releaseVault()) {
        std::cerr << "Vault persistence failed during shutdown; retaining state and retrying." << std::endl;
        Sleep(5000);
    }
    delete m_engine;
}

// ---------- Dashboard ----------

void AppController::updateDashboardCounters() {
    // Count .vault files in the user's Documents/AuraCryptVaults folder
    std::string vaultsDir;
#ifdef _WIN32
    char docPath[MAX_PATH];
    if (SUCCEEDED(SHGetFolderPathA(NULL, CSIDL_PERSONAL, NULL, 0, docPath))) {
        vaultsDir = std::string(docPath) + "\\AuraCryptVaults";
    }
#endif
    m_vaultCount = 0;
    m_encryptedCount = 0;
    if (!vaultsDir.empty() && std::filesystem::exists(vaultsDir)) {
        for (auto& entry : std::filesystem::directory_iterator(vaultsDir)) {
            if (entry.path().extension() == ".vault") {
                m_vaultCount++;
            }
        }
    }
}

// ---------- Main Command Dispatcher ----------

void AppController::handleCommand(const std::string& command) {
    if (command.empty()) return;

    // Commands are pipe-delimited: action|arg1|arg2|...
    // Extract the action (everything before the first '|')
    auto delimPos = command.find('|');
    std::string action = (delimPos != std::string::npos) ? command.substr(0, delimPos) : command;

    try {
    if (action == "create_vault" || action == "create_vault_v2") {
        handleCreateVault(command);
    } else if ((action == "mount_vault" || action == "mount_vault_v2")) {
        handleMountVault(command);
    } else if (action == "dismount_vault") {
        handleDismountVault();
    } else if (action == "prepare_shutdown") {
        prepareShutdown(command == "prepare_shutdown|if_unused");
    } else if (action == "list_vaults") {
        handleListVaults();
    } else if (action == "encrypt") {
        if (delimPos != std::string::npos) {
            requestEncryption(command.substr(delimPos + 1));
        }
    } else if (action == "decrypt") {
        if (delimPos != std::string::npos) {
            requestDecryption(command.substr(delimPos + 1));
        }
    } else if (action == "status") {
        sendJson("status", true, "Vault engine ready");
    } else {
        sendJson("error", false, "Unknown command");
    }
    } catch (const std::exception& e) {
        sendJson(action.find("create_vault")==0 ? "vault_created" : action.find("mount_vault")==0 ? "vault_mounted" : "error",false,e.what());
    }
}

// ---------- Vault Commands ----------

void AppController::handleCreateVault(const std::string& command) {
    // Format: create_vault|path|sizeGB|isDeniable|primaryPassword|hiddenPassword
    auto parts=commandParts(command);
    WipePartsOnExit wipeParts{parts};

    if (parts.size() < 5) {
        sendJson("vault_created", false, "Invalid arguments. Expected: create_vault|path|sizeGB|isDeniable|primaryPassword[|hiddenPassword]");
        return;
    }

    std::string path = parts[1];
    uint64_t sizeGB = boundedNumber(parts[2],500);
    bool isDeniable = (parts[3] == "true" || parts[3] == "1");
    std::string primaryPassword = parts[4];
    std::string hiddenPassword = (parts.size() > 5) ? parts[5] : "";
    WipeOnExit wipePasswords{{&primaryPassword, &hiddenPassword}};
    uint64_t hiddenSizeGB = 0;
    if (parts.size() > 6 && !parts[6].empty()) {
        try {
            hiddenSizeGB = boundedNumber(parts[6],499);
        } catch (...) { throw std::runtime_error("Invalid hidden size"); }
    }

    if (isDeniable && (hiddenPassword.empty() || primaryPassword == hiddenPassword)) {
        sendJson("vault_created", false, "Primary password and hidden password cannot be the same. Plausible deniability requires distinct passwords.");
        return;
    }

    uint64_t sizeBytes = sizeGB * 1024ULL * 1024ULL * 1024ULL;
    uint64_t hiddenSizeBytes = 0;
    if (isDeniable && !hiddenPassword.empty()) {
        if (hiddenSizeGB > 0) {
            hiddenSizeBytes = hiddenSizeGB * 1024ULL * 1024ULL * 1024ULL;
        } else {
            hiddenSizeBytes = sizeBytes / 4; // Hidden volume is 25% of outer by default
        }
    }

    // Refuse before touching the disk: the folder could be on V:, the open vault itself.
    if (m_vaultEngine.isMounted()) {
        sendJson("vault_created", false, "Dismount the open vault before creating another one.");
        return;
    }
    // Ensure the parent directory exists
    std::wstring widePath = toWide(path);
    std::filesystem::path parentDir = std::filesystem::path(widePath).parent_path();
    if (!parentDir.empty() && !std::filesystem::exists(parentDir)) {
        std::filesystem::create_directories(parentDir);
    }

    sendJson("vault_progress", true, "Creating vault at " + path + " (" + std::to_string(sizeGB) + " GB)...");

    bool result = m_vaultEngine.createVault(widePath, sizeBytes, true /*isDynamic*/, 
                                             primaryPassword, hiddenSizeBytes, hiddenPassword);

    if (result) {
        updateDashboardCounters();
        sendJson("vault_created", true, "Vault created successfully at " + path);
    } else {
        sendJson("vault_created", false, m_vaultEngine.lastError());
    }
}

void AppController::handleMountVault(const std::string& command) {
    // Format: mount_vault|path|password
    auto parts=commandParts(command);
    WipePartsOnExit wipeParts{parts};

    if (parts.size() < 3) {
        sendJson("vault_mounted", false, "Invalid arguments. Expected: mount_vault|path|password");
        return;
    }

    std::string path = parts[1];
    std::string password = parts[2];
    WipeOnExit wipePassword{{&password}};
    std::string mode = (parts.size() > 3) ? parts[3] : "auto";
    std::wstring widePath = toWide(path);

    sendJson("vault_progress", true, "Mounting vault " + path + "...");

    if (m_virtualDrive && storedOnDrive(widePath,L"V:\\")) {
        sendJson("vault_mounted",false,"This vault file is stored inside the vault open on V:. Copy it to another drive, then open it from there."); return;
    }
    if (m_virtualDrive) {
        // Wrong credentials must not close the current working volume. This is a
        // read-only header probe; the final mount authenticates its own handle.
        if(!m_vaultEngine.authenticateVault(widePath,password,mode)) {
            sendJson("vault_mounted",false,m_vaultEngine.lastError()); return;
        }
        if(!releaseVault()) {
            sendJson("vault_mounted",false,m_virtualDrive && m_virtualDrive->unfinishedFiles() ? UNFINISHED_FILES : "Vault paused: could not persist its directory. Check the disk and retry Close before opening another."); return;
        }
    }
    if(!m_vaultEngine.mountVault(widePath,password,mode)) { sendJson("vault_mounted",false,m_vaultEngine.lastError()); return; }
    m_virtualDrive=new VirtualDrive(&m_vaultEngine);
    if(!m_virtualDrive->mount(L"V")) {
        // Attachment failed before exposing callbacks; this context only read
        // the candidate's index and has no modified filesystem state to retain.
        m_vaultEngine.dismountVault();
        delete m_virtualDrive; m_virtualDrive=nullptr;
        sendJson("vault_mounted",false,"Cannot attach V:. The letter may be in use, WinFSP may be unavailable, or the directory index is damaged."); return;
    }
    m_mountedPath=path; m_mountedMode=m_vaultEngine.isHiddenVolumeMounted() ? "hidden" : "primary";
    sendJson("vault_mounted",true,m_vaultEngine.isReadOnly() ? "Legacy vault opened read-only on V:. Copy files out to a new vault to upgrade safely." : "Vault opened as drive V:");
}

void AppController::handleDismountVault() {
    const bool ok=releaseVault();
    sendJson("vault_dismounted",ok,ok ? "Vault closed and flushed to disk." : m_virtualDrive && m_virtualDrive->unfinishedFiles() ? UNFINISHED_FILES : "Vault paused: a disk error prevented saving its directory. Keep the app open, restore disk access and retry Close.");
}
bool AppController::releaseVault() {
    if(m_virtualDrive) {
        if(!m_virtualDrive->unmount()) return false;
        delete m_virtualDrive; m_virtualDrive=nullptr;
    }
    m_vaultEngine.dismountVault(); m_mountedPath.clear(); m_mountedMode.clear();
    return true;
}
bool AppController::prepareShutdown(bool onlyIfUnused) {
    if(onlyIfUnused && m_virtualDrive) {
        // Windows can report a close slightly late, and scanners open files for a moment.
        for(int i=0; i<20 && m_virtualDrive->openFiles(); ++i) Sleep(100);
        if(m_virtualDrive->openFiles()) { sendJson("vault_shutdown",false,"A file in the vault is open. Close it, then try again."); return false; }
    }
    const bool ok=releaseVault();
    sendJson("vault_shutdown",ok,ok ? "Vault state saved; shutdown is safe." : m_virtualDrive && m_virtualDrive->unfinishedFiles() ? UNFINISHED_FILES : "Vault paused: shutdown was stopped because its directory could not be saved. Keep the app open, restore disk access and retry Close.");
    return ok;
}

void AppController::handleListVaults() {
    // Scan Documents/AuraCryptVaults for .vault files
    std::string vaultsDir;
#ifdef _WIN32
    char docPath[MAX_PATH];
    if (SUCCEEDED(SHGetFolderPathA(NULL, CSIDL_PERSONAL, NULL, 0, docPath))) {
        vaultsDir = std::string(docPath) + "\\AuraCryptVaults";
    }
#endif

    std::string jsonArray = "[";
    bool first = true;

    if (!vaultsDir.empty() && std::filesystem::exists(vaultsDir)) {
        for (auto& entry : std::filesystem::directory_iterator(vaultsDir)) {
            if (entry.path().extension() == ".vault") {
                if (!first) jsonArray += ",";
                first = false;
                
                uint64_t fileSize = std::filesystem::file_size(entry.path());
                std::string name = entry.path().stem().string();
                std::string fullPath = entry.path().string();
                
                // Escape backslashes for JSON
                std::string escapedPath;
                for (char c : fullPath) {
                    if (c == '\\') escapedPath += "\\\\";
                    else escapedPath += c;
                }
                
                jsonArray += "{\"name\":\"" + name + "\","
                           + "\"path\":\"" + escapedPath + "\","
                           + "\"sizeBytes\":" + std::to_string(fileSize) + ","
                           + "\"mounted\":" + (m_vaultEngine.isMounted() ? "true" : "false") + "}";
            }
        }
    }

    jsonArray += "]";

    std::cout << "{\"action\":\"vault_list\",\"success\":true,\"vaults\":" << jsonArray << "}" << std::endl;
    std::cout.flush();
}

// ---------- File Encryption (existing) ----------

void AppController::requestEncryption(const std::string& path) {
    handleBackgroundAction(toWide(path), true);
}

void AppController::requestDecryption(const std::string& path) {
    handleBackgroundAction(toWide(path), false);
}

void AppController::handleBackgroundAction(const std::wstring& targetPath, bool isEncrypt) {
    if (!m_engine) {
        sendJson(isEncrypt ? "encrypt" : "decrypt", false, "Not authorized. No hardware key loaded.");
        return;
    }

    std::wstring reason;
    if (!isSafeToEncrypt(targetPath, reason)) {
        // Convert wide reason to narrow for JSON
        int len = WideCharToMultiByte(CP_UTF8, 0, reason.c_str(), -1, NULL, 0, NULL, NULL);
        std::string narrowReason(len - 1, 0);
        WideCharToMultiByte(CP_UTF8, 0, reason.c_str(), -1, &narrowReason[0], len, NULL, NULL);
        sendJson(isEncrypt ? "encrypt" : "decrypt", false, "Safety blocked: " + narrowReason);
        return;
    }

    m_progress = 0;
    m_currentTask = isEncrypt ? "Encrypting..." : "Decrypting...";
    sendJson("progress", true, m_currentTask);
    
    m_engine->processTarget(targetPath, isEncrypt);
    
    m_progress = 100;
    m_currentTask = "Idle";
    sendJson(isEncrypt ? "encrypted" : "decrypted", true, "Operation completed.");
    updateDashboardCounters();
}

void AppController::onCryptoProgress(int current, int total, const std::string& fileName) {
    if (total > 0) {
        m_progress = (current * 100) / total;
    }
    sendJson("progress", true, "Processing " + fileName + " (" + std::to_string(m_progress) + "%)");
}

void AppController::onCryptoFinished(bool success, const std::string& message) {
    m_progress = 100;
    m_currentTask = "Idle";
    sendJson("finished", success, message);
    if (success) updateDashboardCounters();
}

void AppController::onCryptoLog(const std::string& message) {
    sendJson("log", true, message);
}

void AppController::addContextMenuEntries() {
    sendJson("context_menu", true, "Context menus added.");
}

bool AppController::isSafeToEncrypt(const std::wstring& target, std::wstring& reason) {
    return ::isSafeToEncrypt(target, reason);
}
