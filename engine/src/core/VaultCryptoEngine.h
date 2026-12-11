#pragma once
#include <string>
#include <vector>
#include <cstdint>
#include <mutex>
#include <windows.h>
#include <bcrypt.h>
#include "LockedMemory.h"

class VaultCryptoEngine {
public:
    static constexpr uint32_t SECTOR_SIZE = 4096;
    static constexpr uint32_t HEADER_SIZE = 131072;
    static constexpr uint32_t DIRECTORY_SECTORS = 256;
    VaultCryptoEngine();
    ~VaultCryptoEngine();
    VaultCryptoEngine(const VaultCryptoEngine&) = delete;
    VaultCryptoEngine& operator=(const VaultCryptoEngine&) = delete;
    bool createVault(const std::wstring&, uint64_t, bool, const std::string&, uint64_t = 0, const std::string& = "");
    bool mountVault(const std::wstring&, const std::string&, const std::string& = "auto");
    // Authenticate a candidate through a separate read-only context. Does not
    // replace this engine's active volume or grant write access to the candidate.
    bool authenticateVault(const std::wstring&, const std::string&, const std::string& = "auto");
    void dismountVault();
    bool readSectors(uint64_t, uint32_t, std::vector<uint8_t>&);
    bool writeSectors(uint64_t, uint32_t, const std::vector<uint8_t>&);
    bool flush();
    bool isMounted() const { return m_isMounted; }
    bool isReadOnly() const { return m_legacy || m_readOnlyHandle; }
    uint32_t directorySectors() const { return m_legacy ? 10 : DIRECTORY_SECTORS; }
    uint64_t getVaultSize() const { return m_vaultSize; }
    bool isHiddenVolumeMounted() const { return m_isHiddenMounted; }
    const std::string& lastError() const { return m_error; }
private:
    bool m_isMounted = false, m_isHiddenMounted = false, m_legacy = false;
    uint64_t m_vaultSize = 0, m_dataOffset = HEADER_SIZE;
    BCRYPT_ALG_HANDLE m_algorithm = nullptr;
    BCRYPT_KEY_HANDLE m_key = nullptr;
    LockedBuffer m_keyObject; // the open volume's expanded key, kept out of the page file
    HANDLE m_file = INVALID_HANDLE_VALUE;
    bool m_readOnlyHandle = false;
    std::recursive_mutex m_ioMutex;
    std::string m_error;
    bool fail(const std::string& text) { m_error = text; return false; }
    bool setKey(const uint8_t*, bool);
    bool crypt(uint64_t, std::vector<uint8_t>&, bool);
    bool openVault(const std::wstring&, const std::string&, const std::string&, bool authenticationOnly);
#ifdef AURACRYPT_TESTING
    friend struct VaultPersistenceTestAccess;
    unsigned m_testWriteFailures = 0, m_testFlushFailures = 0;
    bool m_testFailDataWrites = false; // the index can be saved but file data cannot, like a full host disk
    uint64_t m_testSectorsRead = 0, m_testSectorsWritten = 0;
#endif
};
