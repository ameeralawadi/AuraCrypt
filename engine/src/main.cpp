#include <iostream>
#include <string>
#include <memory>
#include <future>
#include <stdexcept>
#include "core/CryptoEngine.h"
#include "core/FileShredder.h"
#include "core/SafetyFilters.h"
#include <windows.h>
#undef _ReadWriteBarrier
#include <winfsp/winfsp.h>
#include "core/SecurityManager.h"
#include "core/AppController.h"

namespace {
// Overwrites a secret line (PIN, key record, vault command) on every exit path.
struct WipeText {
    std::string& text;
    ~WipeText() { if(!text.empty()) SecureZeroMemory(text.data(),text.size()); }
};
// The key backup record travels over the worker's pipes as hex text, never through a file.
bool decodeKeyRecord(const std::string& hex,std::vector<unsigned char>& record) {
    auto digit=[](char c)->int{ if(c>='0'&&c<='9')return c-'0'; if(c>='a'&&c<='f')return c-'a'+10; if(c>='A'&&c<='F')return c-'A'+10; return -1; };
    if(hex.size()!=152)return false;
    record.assign(76,0);
    for(size_t i=0;i<76;++i) {
        int high=digit(hex[2*i]),low=digit(hex[2*i+1]);
        if(high<0||low<0){SecureZeroMemory(record.data(),record.size());record.clear();return false;}
        record[i]=static_cast<unsigned char>((high<<4)|low);
    }
    return true;
}
uint64_t identityNumber(const wchar_t* value) {
    std::wstring text(value);
    if(text.empty()||text.size()>20||text.find_first_not_of(L"0123456789")!=std::wstring::npos)
        throw std::runtime_error("Invalid approved file identity. No bytes were overwritten.");
    try {return std::stoull(text);}catch(...){throw std::runtime_error("Approved file identity is out of range. No bytes were overwritten.");}
}
}
int wmain(int argc, wchar_t *argv[]) {
    try {
    if(argc>=2 && std::wstring(argv[1])==L"--key-job") {
        if(argc<3)return 1;
        SecurityManager manager;
        std::wstring action=argv[2];
        if(action==L"state") {std::cout<<"{\"exists\":"<<(manager.isFirstRun()?"false":"true")<<",\"pinEnabled\":"<<(manager.isPinEnabled()?"true":"false")<<",\"backendVersion\":\"0.2.0\"}";return 0;}
        std::string pin;pin.reserve(64);std::getline(std::cin,pin);WipeText wipePin{pin}; // reserved: growth would leave copies
        if(pin.size()>8||pin.find_first_not_of("0123456789")!=std::string::npos)return 1;
        if(action==L"import") {
            if(argc!=3)return 1;
            std::string hex;hex.reserve(256);std::getline(std::cin,hex);WipeText wipeHex{hex};
            std::vector<unsigned char> record;
            bool decoded=decodeKeyRecord(hex,record);
            bool ok=decoded&&manager.importKeyRecord(record,pin);
            SecureZeroMemory(pin.data(),pin.size());SecureZeroMemory(hex.data(),hex.size());
            if(!record.empty())SecureZeroMemory(record.data(),record.size());
            if(!ok)std::cerr<<(decoded?manager.lastError():"The key backup is incomplete or damaged. The current key was not replaced.");
            return ok?0:1;
        }
        if(manager.isFirstRun()&&action!=L"create"){std::cerr<<"No file key is available. Restore a backup, or create a key for new encryption.";return 1;}
        if(manager.isFirstRun()&&!manager.isPinEnabled()&&!pin.empty()){std::cerr<<"No desktop PIN is configured. Leave the PIN blank.";return 1;}
        auto [ok,message]=manager.initializeKey(pin);SecureZeroMemory(pin.data(),pin.size());
        if(!ok){std::cerr<<"Could not unlock the file key. Check the desktop PIN and Windows account.";return 1;}
        if(action==L"export") {
            if(argc!=3)return 1;
            std::vector<unsigned char> record;
            if(!manager.exportKeyRecord(record)){std::cerr<<manager.lastError();return 1;}
            static const char digits[]="0123456789abcdef";
            std::string hex;hex.reserve(record.size()*2);
            for(unsigned char byte:record){hex+=digits[byte>>4];hex+=digits[byte&15];}
            std::cout<<hex<<std::endl;
            SecureZeroMemory(hex.data(),hex.size());SecureZeroMemory(record.data(),record.size());
        }
        else if(action!=L"verify"&&action!=L"create")return 1;
        return 0;
    }
    if(argc>=2 && (std::wstring(argv[1])==L"--shred-job" || std::wstring(argv[1])==L"--shred-job-v2")) {
        const bool approvedMode=std::wstring(argv[1])==L"--shred-job-v2";
        if(argc!=(approvedMode?8:4) || (std::wstring(argv[3])!=L"3"&&std::wstring(argv[3])!=L"7")) {
            std::cerr<<"Invalid shred request. No bytes were overwritten.";return approvedMode?2:1;
        }
        FileShredder::ApprovedIdentity approved;
        if(approvedMode){approved.device=identityNumber(argv[4]);approved.fileIndex=identityNumber(argv[5]);approved.size=identityNumber(argv[6]);approved.lastWriteFiletime=identityNumber(argv[7]);}
        std::wstring reason;
        if(!isSafeToEncrypt(argv[2],reason)) {std::cerr<<"This path is protected from shredding. No bytes were overwritten.";return approvedMode?2:1;}
        const auto result=FileShredder::shredFileChecked(argv[2],std::stoi(argv[3]),approvedMode?&approved:nullptr);
        if(!result.succeeded())std::cerr<<result.message;
        return result.succeeded()?0:!approvedMode?1:result.status==FileShredder::Status::Rejected?2:3;
    }
    // --file-job-v2 encrypt|decrypt <file> <folder>: reads the file without changing it and creates one new
    // output in <folder>, printed as "output <path>". --file-job-v2 verify <file>: decrypts in memory and
    // prints "sha256 <hex>" of the plaintext. Neither writes plaintext anywhere else.
    if(argc>=2 && std::wstring(argv[1])==L"--file-job-v2") {
        const std::wstring action=argc>=3?argv[2]:L"";
        if(!((action==L"verify"&&argc==4) || ((action==L"encrypt"||action==L"decrypt")&&argc==5))) return 1;
        std::string pin; pin.reserve(64); std::getline(std::cin,pin); WipeText wipePin{pin};
        if(pin.size()>8 || pin.find_first_not_of("0123456789")!=std::string::npos) return 1;
        SecurityManager key;
        if(key.isFirstRun() && !key.isPinEnabled() && !pin.empty()) { std::cerr<<"No desktop PIN is configured. Leave the PIN blank."; return 1; }
        auto [ok,message]=key.initializeKey(pin);
        SecureZeroMemory(pin.data(),pin.size());
        if(!ok) { std::cerr<<"Could not unlock the desktop key. Check the PIN and Windows account."; return 1; }
        if(!std::filesystem::is_regular_file(argv[3]) || (argc==5 && !std::filesystem::is_directory(argv[4]))) return 1;
        auto fileKey=key.getMasterKey();
        CryptoEngine engine(fileKey);
        SecureZeroMemory(fileKey.data(),fileKey.size()); // the engine holds its own locked copy
        try {
            if(action==L"verify") std::cout<<"sha256 "<<engine.plaintextSha256(argv[3])<<std::endl;
            else {
                const auto output=action==L"encrypt"?engine.encryptFileTo(argv[3],argv[4]):engine.decryptFileTo(argv[3],argv[4]);
                // An output the app is never told about would be orphaned, so remove it if its path can't be reported.
                try { std::cout<<"output "<<output.u8string()<<std::endl; if(!std::cout) throw std::runtime_error("output"); }
                catch(...) { std::error_code ignored; std::filesystem::remove(output,ignored); throw std::runtime_error("Could not report the output file."); }
            }
        } catch(const std::exception& e) { std::cerr<<e.what(); return 1; }
        if(engine.legacyFormatRead) std::cout<<"legacy-format"<<std::endl; // the app warns that block order wasn't checked
        return 0;
    }
    // Initialize WinFSP Side-by-Side bindings
    // Remove FspLoad, dynamic resolution handles it now

    // Basic standard I/O CLI loop to replace Qt UI
    // Password-protected vaults do not depend on the separate file-encryption master key.
    bool vaultOnly=argc>1 && std::wstring(argv[1])==L"--vault-only";
    std::unique_ptr<SecurityManager> security;
    if(!vaultOnly) {
        security=std::make_unique<SecurityManager>();
        auto [success,msg]=security->initializeKey("");
        if(!success) { std::cerr<<"File encryption key unavailable"<<std::endl; return 1; }
    }
    AppController appController(security.get());

    std::cout << "{\"status\": \"ready\", \"message\": \"AuraCrypt engine ready\"}" << std::endl;

    // A simple event loop that waits for commands from Electron via stdin
    std::string line;
    line.reserve(65536); // commands carry vault passwords; a growing buffer would leave copies behind
    while (std::getline(std::cin, line)) {
        if (line == "exit" || line == "quit") {
            if(appController.prepareShutdown())return 0;
            continue; // Persistence failed: retain the drive and accept a retry.
        }
        
        // Let AppController handle the JSON command
        appController.handleCommand(line);
        // Create and open commands carry vault passwords; do not leave them in the reused line buffer.
        if (!line.empty()) SecureZeroMemory(line.data(), line.size());
    }

    // If the host disappears while persistence fails, keep the recoverable RAM
    // state alive and retry slowly. A forced process/OS termination cannot be made safe here.
    while(!appController.prepareShutdown()) {
        std::cerr<<"Vault shutdown is waiting for pending data to be persisted. The native process is retaining recovery state."<<std::endl;
        Sleep(5000);
    }
    return 0;
    } catch(const std::exception& error) {
        std::cerr<<"Native operation failed: "<<error.what()<<std::endl;
        return 1;
    }
}

