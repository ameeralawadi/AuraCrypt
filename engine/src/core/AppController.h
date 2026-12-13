#pragma once

#include <memory>
#include <string>
#include "VaultCryptoEngine.h"
#include "VirtualDrive.h"

class AppController {
public:
    AppController() = default;
    ~AppController();

    // Handles pipe-delimited commands from stdin (sent by Electron)
    void handleCommand(const std::string& command);
    // Emits vault_shutdown and returns false while recoverable state is retained.
    bool prepareShutdown(bool onlyIfUnused=false);

private:
    void handleCreateVault(const std::string& command);
    void handleMountVault(const std::string& command);
    void handleDismountVault();
    bool releaseVault();

    void sendJson(const std::string& action, bool success, const std::string& message = "");
    std::wstring toWide(const std::string& s);

    VaultCryptoEngine m_vaultEngine;
    std::unique_ptr<VirtualDrive> m_virtualDrive; // declared after m_vaultEngine, so destroyed before it

    std::string m_mountedPath;
    std::string m_mountedMode;
#ifdef AURACRYPT_TESTING
    friend struct VaultPersistenceTestAccess;
#endif
};
