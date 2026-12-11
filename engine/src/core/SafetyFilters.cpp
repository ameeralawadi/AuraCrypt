#include "SafetyFilters.h"
#include <filesystem>
#include <vector>
#include <algorithm>
#include <windows.h>

namespace fs = std::filesystem;

const std::vector<std::wstring> DANGEROUS_DIRS = {
    L"windows",
    L"program files",
    L"program files (x86)",
    L"programdata",
    L"users\\default",
    L"users\\public",
    L"appdata",
    L"boot",
    L"system volume information",
    L"$recycle.bin",
    L"recovery"
};

std::wstring toLower(const std::wstring& str) {
    std::wstring lowerStr = str;
    std::transform(lowerStr.begin(), lowerStr.end(), lowerStr.begin(), ::towlower);
    return lowerStr;
}

bool isSafeToEncrypt(const std::wstring& targetPath, std::wstring& outReason) {
    std::error_code ec;
    fs::path path = fs::absolute(fs::path(targetPath), ec);
    if (ec) {
        outReason = L"Invalid path.";
        return false;
    }

    if (!fs::exists(path, ec)) {
        outReason = L"Path does not exist.";
        return false;
    }

    if (path.parent_path() == path) {
        outReason = L"Cannot encrypt root directories.";
        return false;
    }

    std::wstring pathStrLower = toLower(path.wstring());

    for (const auto& dangerous : DANGEROUS_DIRS) {
        std::wstring check1 = L"\\" + dangerous;
        std::wstring check2 = L":\\" + dangerous;
        // Basic check if it contains the dangerous directory
        if (pathStrLower.find(check1) != std::wstring::npos || 
            (pathStrLower.length() >= check2.length() && 
             pathStrLower.compare(pathStrLower.length() - check2.length(), check2.length(), check2) == 0)) {
            outReason = L"Path contains system directory: " + dangerous;
            return false;
        }
    }

    // Check app dir
    wchar_t exePath[MAX_PATH];
    if (GetModuleFileNameW(NULL, exePath, MAX_PATH)) {
        fs::path appDir = fs::path(exePath).parent_path();
        std::wstring appDirLower = toLower(appDir.wstring());
        if (pathStrLower.find(appDirLower) != std::wstring::npos || appDirLower.find(pathStrLower) != std::wstring::npos) {
            outReason = L"Cannot encrypt the application's own directory.";
            return false;
        }
    }

    outReason = L"Path is safe.";
    return true;
}
