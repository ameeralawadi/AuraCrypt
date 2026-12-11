#include "core/VaultCryptoEngine.h"
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <vector>
static void check(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
int main(int argc, char** argv) {
    std::filesystem::path root = std::filesystem::temp_directory_path() / ("auracrypt-regression-" + std::to_string(GetCurrentProcessId()));
    std::filesystem::create_directories(root);
    auto path = (root / L"roundtrip.vault").wstring();
    const uint64_t size = 32ULL * 1024 * 1024;
    std::string test = argc > 1 ? argv[1] : "roundtrip";
    try {
        VaultCryptoEngine engine;
        check(engine.createVault(path, size, true, "primary-test-password", size / 4, "hidden-test-password"), "create failed");
        if (test == "collision") {
            check(!engine.createVault(path, size, true, "replacement"), "Existing vault was overwritten");
        } else {
            check(engine.mountVault(path, "primary-test-password", "primary"), "primary mount failed");
            std::vector<uint8_t> primary(8192), hidden(8192), read;
            for (size_t i=0;i<primary.size();++i) { primary[i]=uint8_t(i*17+11); hidden[i]=uint8_t(i*29+37); }
            check(engine.writeSectors(300, 2, primary), "primary encrypted write failed");
            check(engine.readSectors(300, 2, read) && read == primary, "primary data mismatch");
            auto primarySize = engine.getVaultSize();
            check(!engine.writeSectors(primarySize / 4096, 1, primary), "write beyond primary capacity accepted");
            engine.dismountVault();
            check(engine.mountVault(path, "hidden-test-password", "hidden"), "hidden mount failed");
            check(engine.getVaultSize() == size/4, "hidden capacity mismatch");
            check(primarySize + engine.getVaultSize() <= size - VaultCryptoEngine::HEADER_SIZE, "primary and hidden data overlap");
            check(engine.writeSectors(300,2,hidden), "hidden encrypted write failed");
            engine.dismountVault();
            check(!engine.mountVault(path,"wrong-password","auto"), "wrong password accepted");
            check(engine.mountVault(path,"primary-test-password","auto"), "primary remount failed");
            check(engine.readSectors(300,2,read) && read==primary, "primary changed after hidden writes/remount");
            engine.dismountVault();
            check(engine.mountVault(path,"hidden-test-password","auto"), "hidden remount failed");
            check(engine.readSectors(300,2,read) && read==hidden, "hidden changed after primary remount");
            check(!engine.readSectors(size/4/4096,1,read), "read beyond hidden capacity accepted");
            engine.dismountVault();
        }
        std::filesystem::remove_all(root);
        std::cout << "PASS " << test << std::endl;
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << test << ": " << e.what() << std::endl;
        std::filesystem::remove_all(root);
        return 1;
    }
}
