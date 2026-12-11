#include <windows.h>
#include <bcrypt.h>
#include <winioctl.h>
#include <vector>
#include <cstdint>
#include <cstring>
extern "C" {
#include "argon2.h"
}
#pragma pack(push,1)
struct Header { uint8_t salt[64],wrapped[64]; uint64_t size; uint8_t reserved[264]; };
struct Entry { uint8_t directory; uint64_t size,sector; uint32_t sectors; uint16_t length; };
#pragma pack(pop)
int wmain(int argc,wchar_t** argv) {
    if(argc!=2) return 1;
    HANDLE file=CreateFileW(argv[1],GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr); if(file==INVALID_HANDLE_VALUE) return 2;
    uint64_t fileSize=8ULL*1024*1024; LARGE_INTEGER pos;pos.QuadPart=fileSize;SetFilePointerEx(file,pos,nullptr,FILE_BEGIN);SetEndOfFile(file);
    Header header={}; header.size=fileSize-131072;
    uint8_t kek[64],master[64];for(int i=0;i<64;++i){header.salt[i]=uint8_t(i+1);master[i]=uint8_t(i+63);}
    const char* password="legacy-recovery-password";
    if(argon2id_hash_raw(3,65536,4,password,strlen(password),header.salt,64,kek,64)!=ARGON2_OK) return 3;
    for(int i=0;i<64;++i)header.wrapped[i]=master[i]^kek[i];
    for(int i=0;i<8;++i){reinterpret_cast<uint8_t*>(&header.size)[i]^=kek[i+8];header.reserved[i]="AURAMAGI"[i]^kek[i];}
    pos.QuadPart=0;SetFilePointerEx(file,pos,nullptr,FILE_BEGIN);DWORD done=0;WriteFile(file,&header,sizeof(header),&done,nullptr);
    std::vector<uint8_t> plaintext(12*4096,0);memcpy(plaintext.data(),"AURAFAT1",8);uint32_t count=1;memcpy(plaintext.data()+8,&count,4);
    const wchar_t name[]=L"\\legacy.txt";const char text[]="Legacy data preserved";
    Entry entry={0,sizeof(text)-1,10,1,static_cast<uint16_t>(wcslen(name))};memcpy(plaintext.data()+12,&entry,sizeof(entry));memcpy(plaintext.data()+12+sizeof(entry),name,wcslen(name)*2);memcpy(plaintext.data()+10*4096,text,sizeof(text)-1);
    BCRYPT_ALG_HANDLE alg;BCRYPT_KEY_HANDLE key;
    if(BCryptOpenAlgorithmProvider(&alg,BCRYPT_AES_ALGORITHM,nullptr,0)<0 || BCryptSetProperty(alg,BCRYPT_CHAINING_MODE,(PUCHAR)BCRYPT_CHAIN_MODE_CBC,sizeof(BCRYPT_CHAIN_MODE_CBC),0)<0 || BCryptGenerateSymmetricKey(alg,&key,nullptr,0,master,32,0)<0)return 4;
    for(uint64_t i=0;i<12;++i){uint8_t iv[16]={};memcpy(iv,&i,8);ULONG written=0;if(BCryptEncrypt(key,plaintext.data()+i*4096,4096,nullptr,iv,16,plaintext.data()+i*4096,4096,&written,0)<0)return 5;}
    pos.QuadPart=131072;SetFilePointerEx(file,pos,nullptr,FILE_BEGIN);WriteFile(file,plaintext.data(),static_cast<DWORD>(plaintext.size()),&done,nullptr);
    BCryptDestroyKey(key);BCryptCloseAlgorithmProvider(alg,0);CloseHandle(file);return 0;
}
