#pragma once
#include <string>
#include <vector>
#include <filesystem>
#include <tuple>
#include <memory>
#include <mutex>

class SecurityManager {
public:
    SecurityManager();
    ~SecurityManager();
    SecurityManager(const SecurityManager&) = delete;
    SecurityManager& operator=(const SecurityManager&) = delete;
    bool isFirstRun() const;
    bool isPinEnabled() const;
    bool setPinEnabled(bool enabled);
    std::tuple<bool, std::string> initializeKey(const std::string& pin = "");
    bool updatePin(const std::string& newPin);
    std::vector<unsigned char> getMasterKey() const;
    bool exportKey(const std::filesystem::path& destPath) const;
    bool importKey(const std::filesystem::path& sourcePath, const std::string& pin);
    // In-memory forms used by the app, so the 76-byte backup record never touches a temporary file.
    bool exportKeyRecord(std::vector<unsigned char>& record) const;
    bool importKeyRecord(const std::vector<unsigned char>& record, const std::string& pin);
    const std::string& lastError() const { return m_error; }

private:
    struct KeyStoreLease;
    std::unique_ptr<KeyStoreLease> m_lease;
    std::filesystem::path appDir;
    std::vector<unsigned char> masterKey, m_loadedRecord;
    bool m_isolated = false;
    mutable std::recursive_mutex m_mutex;
    mutable std::string m_error;
    bool readPinPolicy() const;
    bool writePinPolicy(bool enabled) const;
    void recoverTransaction(bool requireCleanup) const;
    bool commitRecord(const std::vector<unsigned char>& protectedRecord, bool pinEnabled,
                      bool exclusiveCreate);
    std::vector<unsigned char> makeWrappedRecord(const std::vector<unsigned char>& key,
                                                const std::string& actualPin) const;
    bool unwrapRecord(const std::vector<unsigned char>& record,const std::string& actualPin,
                      std::vector<unsigned char>& key) const;
    std::vector<unsigned char> deriveKEK(const std::vector<unsigned char>& salt, const std::string& pin) const;
    bool protectData(const std::vector<unsigned char>& plaintext, std::vector<unsigned char>& ciphertext) const;
    bool unprotectData(const std::vector<unsigned char>& ciphertext, std::vector<unsigned char>& plaintext) const;
    bool testFault(const char* point) const;
};
