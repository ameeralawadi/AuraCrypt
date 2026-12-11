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

    void processTarget(const std::wstring& path, bool isEncrypt);

    // Set when a decrypt read a file older than format v3, which can't detect missing or reordered blocks.
    bool legacyFormatRead = false;

private:
    std::vector<unsigned char> masterKey;
    std::atomic<int> processedCount;
    std::atomic<int> totalFiles;
    int m_shredPasses = 7;

    void processTargetInternal(const std::wstring& path, bool isEncrypt);
    bool processFile(const std::filesystem::path& path, bool isEncrypt);
};
