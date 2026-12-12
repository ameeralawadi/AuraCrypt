#pragma once

#include <string>
#include <vector>
#include <filesystem>
#include <atomic>
#include <functional>

class CryptoEngine {
public:
    explicit CryptoEngine(const std::vector<unsigned char>& masterKey);
    ~CryptoEngine();

    void setShredPasses(int passes);
    int getShredPasses() const;

    // Callbacks to replace signals
    std::function<void(int current, int total, const std::string& fileName)> onProgress;
    std::function<void(const std::string& message)> onLog;
    std::function<void(bool success, const std::string& message)> onFinished;

    // Encrypts or decrypts a file or folder in place: each input is removed after its output is written.
    void processTarget(const std::wstring& path, bool isEncrypt);

    // Single-file jobs that never modify or remove the input. The output is created in folder without
    // replacing any file; its path is returned. They throw on failure and leave no partial output.
    std::filesystem::path encryptFileTo(const std::filesystem::path& input, const std::filesystem::path& folder);
    std::filesystem::path decryptFileTo(const std::filesystem::path& input, const std::filesystem::path& folder);
    // Decrypts in memory and returns the SHA-256 of the plaintext as hex; nothing is written to disk.
    std::string plaintextSha256(const std::filesystem::path& input);

    // Set when a decrypt read a file older than format v3, which can't detect missing or reordered blocks.
    bool legacyFormatRead = false;

private:
    std::vector<unsigned char> masterKey;
    std::atomic<int> processedCount;
    std::atomic<int> totalFiles;
    int m_shredPasses = 7;

    void processTargetInternal(const std::wstring& path, bool isEncrypt);
    bool processFile(const std::filesystem::path& path, bool isEncrypt);
    std::filesystem::path transformFile(const std::filesystem::path& path, bool isEncrypt, const std::filesystem::path& folder,
                                        bool consumeInput, std::string* plaintextHash);
};
