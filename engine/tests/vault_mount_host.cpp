#include "core/VirtualDrive.h"
#include <filesystem>
#include <iostream>
#include <memory>
int wmain(int argc, wchar_t** argv) {
    if(argc!=3) return 2;
    VaultCryptoEngine engine;
    if(!engine.createVault(argv[1],64ULL*1024*1024,true,"primary-test-password",16ULL*1024*1024,"hidden-test-password")) return 3;
    std::unique_ptr<VirtualDrive> drive;
    std::cout<<"READY"<<std::endl;
    std::string command;
    while(std::getline(std::cin,command)) {
        if(drive) { drive->unmount(); drive.reset(); }
        if(command=="exit") break;
        if(command=="close") { std::cout<<"CLOSED"<<std::endl; continue; }
        bool hidden=command=="hidden";
        if(!engine.mountVault(argv[1],hidden ? "hidden-test-password" : "primary-test-password",hidden ? "hidden" : "primary")) { std::cout<<"FAILED crypto"<<std::endl; continue; }
        drive=std::make_unique<VirtualDrive>(&engine);
        bool ok=drive->mount(argv[2]);
        std::cout<<(ok ? "MOUNTED" : "FAILED filesystem")<<std::endl;
    }
}
