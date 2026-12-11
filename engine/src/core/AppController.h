#pragma once

#include <string>
#include "SecurityManager.h"
#include "CryptoEngine.h"
#include "VaultCryptoEngine.h"
#include "VirtualDrive.h"

class AppController {
public:
    explicit AppController(SecurityManager* securityManager);
    ~AppController();

    // Handles pipe-delimited commands from stdin (sent by Electron)
    void handleCommand(const std::string& command);
    // Emits vault_shutdown and returns false while recoverable state is retained.
    bool prepareShutdown(bool onlyIfUnused=false);

private:
    void requestEncryption(const std::string& path);
    void requestDecryption(const std::string& path);
    void addContextMenuEntries();
    
    // Callbacks for CryptoEngine
    void onCryptoProgress(int current, int total, const std::string& fileName);
    void onCryptoFinished(bool success, const std::string& message);
    void onCryptoLog(const std::string& message);

    void updateDashboardCounters();
    bool isSafeToEncrypt(const std::wstring& target, std::wstring& reason);
    void handleBackgroundAction(const std::wstring& targetPath, bool isEncrypt);

    // Vault commands
    void handleCreateVault(const std::string& command);
    void handleMountVault(const std::string& command);
    void handleDismountVault();
    bool releaseVault();
    void handleListVaults();

    // Helpers
    void sendJson(const std::string& action, bool success, const std::string& message = "");
    std::wstring toWide(const std::string& s);

    SecurityManager* m_securityManager;
    CryptoEngine* m_engine;
    VaultCryptoEngine m_vaultEngine;
    VirtualDrive* m_virtualDrive = nullptr;

    std::string m_mountedPath;
    std::string m_mountedMode;
    int m_encryptedCount = 0;
    int m_vaultCount = 0;
    int m_progress = 0;
    std::string m_currentTask;
#ifdef AURACRYPT_TESTING
    friend struct VaultPersistenceTestAccess;
#endif
};
