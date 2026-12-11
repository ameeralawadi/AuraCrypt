#include "FileShredder.h"
#include <windows.h>
#include <bcrypt.h>
#include <vector>
#include <algorithm>
#include <cstring>
#include <stdexcept>

namespace {
struct FileHandle {
    HANDLE value=INVALID_HANDLE_VALUE;
    ~FileHandle(){if(value!=INVALID_HANDLE_VALUE)CloseHandle(value);}
};
uint64_t joined(DWORD high,DWORD low){return (uint64_t(high)<<32)|low;}
void scrambleName(HANDLE file,const std::wstring& path){
    // A cosmetic failure must not cause a path-based fallback or prevent unlink.
    try {
        auto name=FileShredder::generateRandomFilename();if(name.empty())return;
        auto replacement=(std::filesystem::path(path).parent_path()/name).wstring();
        const auto byteCount=replacement.size()*sizeof(wchar_t);
        if(byteCount>MAXDWORD)return;
        std::vector<unsigned char> bytes(FIELD_OFFSET(FILE_RENAME_INFO,FileName)+byteCount,0);
        auto info=reinterpret_cast<FILE_RENAME_INFO*>(bytes.data());
        info->ReplaceIfExists=FALSE;info->RootDirectory=nullptr;info->FileNameLength=static_cast<DWORD>(byteCount);
        memcpy(info->FileName,replacement.data(),byteCount);
        SetFileInformationByHandle(file,FileRenameInfo,info,static_cast<DWORD>(bytes.size()));
    }catch(...){ /* Still attempt deletion through the already verified handle. */ }
}
}
std::wstring FileShredder::generateRandomFilename(size_t length){
    static constexpr wchar_t chars[]=L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    std::vector<unsigned char> random(length);
    if(length>MAXDWORD||BCryptGenRandom(nullptr,random.data(),static_cast<ULONG>(length),BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0)return L"";
    std::wstring result;result.reserve(length+4);
    for(auto value:random)result+=chars[value%(sizeof(chars)/sizeof(chars[0])-1)];
    return result+L".tmp";
}
FileShredder::Result FileShredder::shredFileChecked(const std::wstring& path,int passes,const ApprovedIdentity* approved){
    Result result;
    if(passes!=3&&passes!=7){result.message="Invalid shred method. No bytes were overwritten.";return result;}
    try {
        FileHandle file;
        file.value=CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE|DELETE,0,nullptr,OPEN_EXISTING,
                               FILE_FLAG_WRITE_THROUGH|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
        BY_HANDLE_FILE_INFORMATION info{};LARGE_INTEGER length{};
        if(file.value==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(file.value,&info)||
           (info.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT))||info.nNumberOfLinks!=1||
           !GetFileSizeEx(file.value,&length)||length.QuadPart<0){
            result.message="Could not open a regular, unlinked file exclusively for shredding. No bytes were overwritten.";return result;
        }
        if(approved&&(approved->device!=info.dwVolumeSerialNumber||
           approved->fileIndex!=joined(info.nFileIndexHigh,info.nFileIndexLow)||
           approved->size!=static_cast<uint64_t>(length.QuadPart)||
           approved->lastWriteFiletime!=joined(info.ftLastWriteTime.dwHighDateTime,info.ftLastWriteTime.dwLowDateTime))){
            result.message="The selected file changed after approval. No bytes were overwritten. Remove it from the queue and review it again.";return result;
        }
        std::vector<unsigned char> buffer(4*1024*1024);
        for(int pass=0;pass<passes;++pass){
            LARGE_INTEGER zero{};
            if(!SetFilePointerEx(file.value,zero,nullptr,FILE_BEGIN))throw std::runtime_error("Could not seek during shredding.");
            if(pass<2)std::fill(buffer.begin(),buffer.end(),pass==0?0:255);
            LONGLONG remaining=length.QuadPart;
            while(remaining>0){
                DWORD count=static_cast<DWORD>(std::min<LONGLONG>(remaining,buffer.size()));
                if(pass>=2&&BCryptGenRandom(nullptr,buffer.data(),count,BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0)
                    throw std::runtime_error("Could not generate overwrite data.");
                result.status=Status::PartialOverwrite;
                DWORD written=0;
                if(!WriteFile(file.value,buffer.data(),count,&written,nullptr)||written!=count)
                    throw std::runtime_error("An overwrite failed.");
                remaining-=written;
            }
            if(!FlushFileBuffers(file.value))throw std::runtime_error("An overwrite flush failed.");
        }
        result.status=Status::OverwrittenNotDeleted;
        scrambleName(file.value,path);
        FILE_DISPOSITION_INFO disposition{};disposition.DeleteFile=TRUE;
        if(!SetFileInformationByHandle(file.value,FileDispositionInfo,&disposition,sizeof(disposition))){
            result.message="Overwrite passes completed, but Windows could not remove the verified file. Its contents were overwritten.";return result;
        }
        if(!CloseHandle(file.value)){
            result.message="Overwrite passes completed, but closing the deletion handle failed. The file may remain.";return result;
        }
        file.value=INVALID_HANDLE_VALUE;
        result.status=Status::Deleted;result.message="The verified file was overwritten and removed.";return result;
    }catch(const std::exception&){
        result.message=result.status==Status::Rejected?
            "Shredding was rejected before any overwrite. No bytes were overwritten.":
            "Shredding failed after overwriting began. The verified file may be partially overwritten and was not deliberately deleted.";
        return result;
    }
}
bool FileShredder::shredFile(const std::wstring& path,int passes){return shredFileChecked(path,passes).succeeded();}
