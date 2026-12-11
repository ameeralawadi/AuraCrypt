// Dedicated disposable-fixture probe. Never installed as the application executable.
#include "core/SecurityManager.h"
#include <windows.h>
#include <bcrypt.h>
#include <iostream>
#include <sstream>
#include <iomanip>
#include <filesystem>
#include <stdexcept>

namespace fs=std::filesystem;
std::string fingerprint(std::vector<unsigned char> key){
    BCRYPT_ALG_HANDLE algorithm=nullptr;BCRYPT_HASH_HANDLE hash=nullptr;unsigned char digest[32]{};
    if(BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,0)<0||
       BCryptCreateHash(algorithm,&hash,nullptr,0,nullptr,0,0)<0||
       BCryptHashData(hash,key.data(),static_cast<ULONG>(key.size()),0)<0||
       BCryptFinishHash(hash,digest,sizeof(digest),0)<0)throw std::runtime_error("Fingerprint generation failed.");
    BCryptDestroyHash(hash);BCryptCloseAlgorithmProvider(algorithm,0);SecureZeroMemory(key.data(),key.size());
    std::ostringstream out;for(auto byte:digest)out<<std::hex<<std::setw(2)<<std::setfill('0')<<static_cast<unsigned int>(byte);return out.str();
}
int wmain(int argc,wchar_t* argv[]){
    try {
        wchar_t isolated[32768];DWORD length=GetEnvironmentVariableW(L"AURACRYPT_FILE_KEY_DIR",isolated,32768);
        if(!length||length>=32768||!fs::path(isolated).is_absolute()||!fs::exists(fs::path(isolated)/L".security-safety-test"))
            throw std::runtime_error("This probe requires an explicitly marked isolated key directory.");
        if(argc<2)throw std::runtime_error("Probe command required.");
        const std::wstring action=argv[1];
        if(action==L"identity"){
            if(argc!=3)throw std::runtime_error("Identity path required.");
            HANDLE file=CreateFileW(argv[2],FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
            BY_HANDLE_FILE_INFORMATION info{};LARGE_INTEGER size{};
            if(file==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(file,&info)||!GetFileSizeEx(file,&size))throw std::runtime_error("Could not inspect the disposable identity fixture.");
            CloseHandle(file);
            std::cout<<"{\"dev\":\""<<uint64_t(info.dwVolumeSerialNumber)<<"\",\"ino\":\""<<((uint64_t(info.nFileIndexHigh)<<32)|info.nFileIndexLow)
                     <<"\",\"size\":\""<<uint64_t(size.QuadPart)<<"\",\"mtimeFiletime\":\""<<((uint64_t(info.ftLastWriteTime.dwHighDateTime)<<32)|info.ftLastWriteTime.dwLowDateTime)<<"\"}";
            return 0;
        }
        SecurityManager manager;
        if(action==L"hold") {std::cout<<"READY"<<std::endl;std::string release;std::getline(std::cin,release);return 0;}
        if(action==L"import") {if(argc!=3)throw std::runtime_error("Import path required.");std::string pin;std::getline(std::cin,pin);if(!manager.importKey(argv[2],pin))throw std::runtime_error(manager.lastError());std::cout<<fingerprint(manager.getMasterKey());return 0;}
        if(action==L"state"){std::cout<<(manager.isFirstRun()?"missing":"present")<<":"<<(manager.isPinEnabled()?"pin":"nopin");return 0;}
        std::string pin;std::getline(std::cin,pin);auto [success,message]=manager.initializeKey(pin);
        if(!success)throw std::runtime_error(message);
        if(action==L"change"){std::string next;std::getline(std::cin,next);if(!manager.updatePin(next))throw std::runtime_error(manager.lastError());}
        else if(action==L"export"){if(argc!=3||!manager.exportKey(argv[2]))throw std::runtime_error(manager.lastError());}
        else if(action!=L"create"&&action!=L"verify")throw std::runtime_error("Unknown probe command.");
        std::cout<<fingerprint(manager.getMasterKey());return 0;
    }catch(const std::exception& error){std::cerr<<error.what()<<std::endl;return 1;}
}
