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
        if (pathStrLower.find(check1) != std::wstring::npos || 
            (pathStrLower.length() >= check2.length() && 
             pathStrLower.compare(pathStrLower.length() - check2.length(), check2.length(), check2) == 0)) {
            outReason = L"Path contains system directory: " + dangerous;
            return false;
        }
    }

    // A path longer than the buffer is truncated without an error code, so grow until it fits; never compare a cut-off path.
    std::wstring exePath(MAX_PATH, L'\0');
    DWORD length = 0;
    while ((length = GetModuleFileNameW(NULL, &exePath[0], static_cast<DWORD>(exePath.size()))) == exePath.size() && exePath.size() < 32768)
        exePath.resize(exePath.size() * 2);
    if (length == 0 || length >= exePath.size()) {
        outReason = L"Cannot locate the application's own directory.";
        return false;
    }
    exePath.resize(length);
    fs::path appDir = fs::path(exePath).parent_path();
    std::wstring appDirLower = toLower(appDir.wstring());
    if (pathStrLower.find(appDirLower) != std::wstring::npos || appDirLower.find(pathStrLower) != std::wstring::npos) {
        outReason = L"Cannot encrypt the application's own directory.";
        return false;
    }

    outReason = L"Path is safe.";
    return true;
}
