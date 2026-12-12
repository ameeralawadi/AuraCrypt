#include "CryptoEngine.h"
#include <windows.h>
#include <bcrypt.h>
#include <fstream>
#include <iostream>
#include <thread>
#include <future>
#include <random>
#include <cstring>
#include <algorithm>
#include <cwctype>
#include <memory>

#include "FileShredder.h"
#include "LockedMemory.h"

#ifndef NT_SUCCESS
#define NT_SUCCESS(Status) (((NTSTATUS)(Status)) >= 0)
#endif

namespace fs = std::filesystem;

const int CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB chunks for massive file throughput
const std::string EXTENSION = ".usbcrypt";
const char MAGIC_BYTES[8] = {'A','M','O','R','I','0','2','\0'};    // v2: read only, never written again
const char MAGIC_BYTES_V3[8] = {'A','M','O','R','I','0','3','\0'};

// v3 binds every AES-GCM unit to this file and to its place in it, so blocks cannot be cut off,
// reordered, duplicated or moved between files, and a name block cannot be moved onto another file's data.
// Layout: magic(8) | fileId(16) | u32 nameBlockSize | name block | chunks (nonce 12, tag 16, u32 len, data).
static void appendLittleEndian(std::vector<unsigned char>& out, uint64_t value, int bytes) {
    for (int i = 0; i < bytes; i++) out.push_back(static_cast<unsigned char>(value >> (8 * i)));
}
static std::vector<unsigned char> nameAad(const std::vector<unsigned char>& fileId, uint32_t nameBlockSize) {
    std::vector<unsigned char> aad(MAGIC_BYTES_V3, MAGIC_BYTES_V3 + 8);
    aad.insert(aad.end(), fileId.begin(), fileId.end());
    appendLittleEndian(aad, nameBlockSize, 4);
    for (char c : std::string("name")) aad.push_back(static_cast<unsigned char>(c));
    return aad;
}
static std::vector<unsigned char> chunkAad(const std::vector<unsigned char>& fileId, uint64_t index, bool isFinal) {
    std::vector<unsigned char> aad(MAGIC_BYTES_V3, MAGIC_BYTES_V3 + 8);
    aad.insert(aad.end(), fileId.begin(), fileId.end());
    appendLittleEndian(aad, index, 8);
    aad.push_back(isFinal ? 1 : 0);
    return aad;
}

static std::string utf8_encode(const std::wstring &wstr) {
    if (wstr.empty()) return std::string();
    int size_needed = WideCharToMultiByte(CP_UTF8, 0, &wstr[0], (int)wstr.size(), NULL, 0, NULL, NULL);
    std::string strTo(size_needed, 0);
    WideCharToMultiByte(CP_UTF8, 0, &wstr[0], (int)wstr.size(), &strTo[0], size_needed, NULL, NULL);
    return strTo;
}

static std::wstring utf8_decode(const std::string &str) {
    if (str.empty()) return std::wstring();
    int size_needed = MultiByteToWideChar(CP_UTF8, 0, &str[0], (int)str.size(), NULL, 0);
    std::wstring wstrTo(size_needed, 0);
    MultiByteToWideChar(CP_UTF8, 0, &str[0], (int)str.size(), &wstrTo[0], size_needed);
    return wstrTo;
}

CryptoEngine::CryptoEngine(const std::vector<unsigned char>& masterKey)
    : masterKey(masterKey), processedCount(0), totalFiles(0), m_shredPasses(7) {
    lockKeyPages(this->masterKey); // the file key copy stays out of the page file
}
CryptoEngine::~CryptoEngine() { wipeKey(masterKey); }

void CryptoEngine::setShredPasses(int passes) {
    m_shredPasses = passes;
}

int CryptoEngine::getShredPasses() const {
    return m_shredPasses;
}

void CryptoEngine::processTarget(const std::wstring& path, bool isEncrypt) {
    processTargetInternal(path, isEncrypt);
}

static bool hasEncryptedExtension(const fs::path& path) {
    auto extension=path.extension().wstring();
    std::transform(extension.begin(),extension.end(),extension.begin(),::towlower);
    return extension == L".usbcrypt" || extension == L".auracrypt";
}

// Creates a new, uniquely named partial file in the output folder; an existing file is never opened or truncated.
static fs::path createPartial(const fs::path& folder) {
    for (int attempt = 0; attempt < 8; attempt++) {
        const auto name = FileShredder::generateRandomFilename(20);
        if (name.empty()) break;
        const auto partial = folder / (L"~AuraCrypt-partial-" + name);
        HANDLE file = CreateFileW(partial.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file != INVALID_HANDLE_VALUE) { CloseHandle(file); return partial; }
        if (GetLastError() != ERROR_FILE_EXISTS) break;
    }
    throw std::runtime_error("Cannot create the output in the selected folder.");
}

// Gives the finished partial file its name without replacing anything; numbered names avoid collisions when allowed.
static fs::path publishPartial(const fs::path& partial, const fs::path& folder, const fs::path& name, bool numbered) {
    const auto stem = name.stem().wstring(), extension = name.extension().wstring();
    for (int index = 0; index < (numbered ? 10000 : 1); index++) {
        const auto target = index ? folder / (stem + L" (decrypted " + std::to_wstring(index) + L")" + extension) : folder / name;
        if (MoveFileExW(partial.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH)) return target;
        const auto error = GetLastError();
        if (error != ERROR_ALREADY_EXISTS && error != ERROR_FILE_EXISTS) throw std::runtime_error("Could not save the output file.");
    }
    throw std::runtime_error(numbered ? "Choose a folder with fewer duplicate file names." : "The output already exists.");
}

// Removes an unfinished partial file on every failure path.
struct PartialGuard {
    fs::path path;
    ~PartialGuard() { if (!path.empty()) { std::error_code ignored; fs::remove(path, ignored); } }
};

struct Sha256 {
    BCRYPT_ALG_HANDLE alg = NULL;
    BCRYPT_HASH_HANDLE hash = NULL;
    Sha256() {
        if (!NT_SUCCESS(BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, NULL, 0)) ||
            !NT_SUCCESS(BCryptCreateHash(alg, &hash, NULL, 0, NULL, 0, 0))) {
            if (alg) BCryptCloseAlgorithmProvider(alg, 0);
            throw std::runtime_error("Windows cryptography operation failed.");
        }
    }
    ~Sha256() { if (hash) BCryptDestroyHash(hash); if (alg) BCryptCloseAlgorithmProvider(alg, 0); }
    Sha256(const Sha256&) = delete;
    Sha256& operator=(const Sha256&) = delete;
    void add(const unsigned char* data, ULONG size) {
        if (size && !NT_SUCCESS(BCryptHashData(hash, const_cast<PUCHAR>(data), size, 0))) throw std::runtime_error("Windows cryptography operation failed.");
    }
    std::string hex() {
        unsigned char digest[32];
        if (!NT_SUCCESS(BCryptFinishHash(hash, digest, sizeof(digest), 0))) throw std::runtime_error("Windows cryptography operation failed.");
        static const char digits[] = "0123456789abcdef";
        std::string text;
        for (unsigned char byte : digest) { text += digits[byte >> 4]; text += digits[byte & 15]; }
        return text;
    }
};

fs::path CryptoEngine::encryptFileTo(const fs::path& input, const fs::path& folder) {
    return transformFile(input, true, folder, false, nullptr);
}
fs::path CryptoEngine::decryptFileTo(const fs::path& input, const fs::path& folder) {
    return transformFile(input, false, folder, false, nullptr);
}
std::string CryptoEngine::plaintextSha256(const fs::path& input) {
    std::string hash;
    transformFile(input, false, fs::path(), false, &hash);
    return hash;
}

bool CryptoEngine::processFile(const std::filesystem::path& path, bool isEncrypt) {
    if (isEncrypt == hasEncryptedExtension(path)) return false;
    try {
        transformFile(path, isEncrypt, path.parent_path(), true, nullptr);
    } catch (const std::exception& e) {
        if (onLog) {
            onLog("Error processing " + utf8_encode(path.wstring()) + ": " + e.what());
        }
        return false;
    }

    int current = ++processedCount;
    if (onProgress) {
        onProgress(current, totalFiles, utf8_encode(path.wstring()));
    }
    return true;
}

fs::path CryptoEngine::transformFile(const fs::path& path, bool isEncrypt, const fs::path& folder, bool consumeInput, std::string* plaintextHash) {
        if (isEncrypt == hasEncryptedExtension(path))
            throw std::runtime_error(isEncrypt ? "This file already has an encrypted extension." : "Select an .AuraCrypt file.");
        if (isEncrypt) {
            const std::wstring chars = L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
            std::random_device rd;
            std::mt19937 gen(rd());
            std::uniform_int_distribution<> dis(0, chars.size() - 1);
            std::wstring newName;
            for (size_t i = 0; i < 20; ++i) {
                newName += chars[dis(gen)];
            }
            newName += L".AuraCrypt";

            BCRYPT_ALG_HANDLE hAlg = NULL;
            if(!NT_SUCCESS(BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_AES_ALGORITHM, NULL, 0))) throw std::runtime_error("Windows cryptography operation failed.");
            if(!NT_SUCCESS(BCryptSetProperty(hAlg, BCRYPT_CHAINING_MODE, (PUCHAR)BCRYPT_CHAIN_MODE_GCM, sizeof(BCRYPT_CHAIN_MODE_GCM), 0))) throw std::runtime_error("Windows cryptography operation failed.");
            LockedBuffer keyObject;
            BCRYPT_KEY_HANDLE hKey = NULL;
            KeyHandleGuard keyGuard{hKey};
            if(!NT_SUCCESS(createLockedKey(hAlg, &hKey, keyObject, masterKey.data(), static_cast<ULONG>(masterKey.size())))) throw std::runtime_error("Windows cryptography operation failed.");
            BCRYPT_ALG_HANDLE hRng = NULL;
            if(!NT_SUCCESS(BCryptOpenAlgorithmProvider(&hRng, BCRYPT_RNG_ALGORITHM, NULL, 0))) throw std::runtime_error("Windows cryptography operation failed.");
            std::ifstream in(path, std::ios::binary);
            if(!in) throw std::runtime_error("Cannot open the file or create its output.");
            PartialGuard partial{createPartial(folder)}; // declared before out, so out is closed before removal
            std::ofstream out(partial.path, std::ios::binary);

            if(!out) throw std::runtime_error("Cannot open the file or create its output.");
            out.write(MAGIC_BYTES_V3, 8);
            std::vector<unsigned char> fileId(16);
            if(!NT_SUCCESS(BCryptGenRandom(hRng, fileId.data(), static_cast<ULONG>(fileId.size()), 0))) throw std::runtime_error("Windows cryptography operation failed.");
            out.write(reinterpret_cast<const char*>(fileId.data()), fileId.size());
            std::string u8Name = utf8_encode(path.filename().wstring());
            const uint32_t totalMetaSize = static_cast<uint32_t>(12 + 16 + u8Name.size()); // GCM ciphertext is as long as the name
            const auto metaAad = nameAad(fileId, totalMetaSize);

            std::vector<unsigned char> metaNonce(12);
            if(!NT_SUCCESS(BCryptGenRandom(hRng, metaNonce.data(), metaNonce.size(), 0))) throw std::runtime_error("Windows cryptography operation failed.");
            std::vector<unsigned char> metaTag(16);

            BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO metaAuth;
            BCRYPT_INIT_AUTH_MODE_INFO(metaAuth);
            metaAuth.pbNonce = metaNonce.data();
            metaAuth.cbNonce = metaNonce.size();
            metaAuth.pbTag = metaTag.data();
            metaAuth.cbTag = metaTag.size();
            metaAuth.pbAuthData = const_cast<PUCHAR>(metaAad.data());
            metaAuth.cbAuthData = static_cast<ULONG>(metaAad.size());

            std::vector<unsigned char> metaOutBuf(u8Name.size());
            ULONG metaCbResult = 0;
            if(!NT_SUCCESS(BCryptEncrypt(hKey, (PUCHAR)u8Name.data(), u8Name.size(), &metaAuth, NULL, 0, metaOutBuf.data(), metaOutBuf.size(), &metaCbResult, 0))) throw std::runtime_error("Could not encrypt the file name.");
            if(metaCbResult != u8Name.size()) throw std::runtime_error("Could not encrypt the file name.");

            out.write(reinterpret_cast<const char*>(&totalMetaSize), sizeof(totalMetaSize));
            out.write(reinterpret_cast<const char*>(metaNonce.data()), metaNonce.size());
            out.write(reinterpret_cast<const char*>(metaTag.data()), metaTag.size());
            out.write(reinterpret_cast<const char*>(metaOutBuf.data()), metaCbResult);

            std::vector<unsigned char> inBuf(CHUNK_SIZE);
            std::vector<unsigned char> outBuf(CHUNK_SIZE);

            // Always ends with exactly one chunk marked final; an empty file is a single empty final chunk.
            for (uint64_t index = 0;; index++) {
                in.read(reinterpret_cast<char*>(inBuf.data()), inBuf.size());
                const std::streamsize bytesRead = in.gcount();
                if (in.bad()) throw std::runtime_error("Could not read the file.");
                const bool isFinal = in.eof() || in.peek() == std::char_traits<char>::eof();
                if (in.bad()) throw std::runtime_error("Could not read the file.");
                const auto aad = chunkAad(fileId, index, isFinal);

                std::vector<unsigned char> nonce(12);
                if(!NT_SUCCESS(BCryptGenRandom(hRng, nonce.data(), nonce.size(), 0))) throw std::runtime_error("Windows cryptography operation failed.");
                std::vector<unsigned char> tag(16);

                BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO authInfo;
                BCRYPT_INIT_AUTH_MODE_INFO(authInfo);
                authInfo.pbNonce = nonce.data();
                authInfo.cbNonce = nonce.size();
                authInfo.pbTag = tag.data();
                authInfo.cbTag = tag.size();
                authInfo.pbAuthData = const_cast<PUCHAR>(aad.data());
                authInfo.cbAuthData = static_cast<ULONG>(aad.size());

                ULONG cbResult = 0;
                if(!NT_SUCCESS(BCryptEncrypt(hKey, inBuf.data(), static_cast<ULONG>(bytesRead), &authInfo, NULL, 0, outBuf.data(), outBuf.size(), &cbResult, 0))) throw std::runtime_error("Could not encrypt a data block.");

                out.write(reinterpret_cast<const char*>(nonce.data()), nonce.size());
                out.write(reinterpret_cast<const char*>(tag.data()), tag.size());
                uint32_t len = cbResult;
                out.write(reinterpret_cast<const char*>(&len), sizeof(len));
                out.write(reinterpret_cast<const char*>(outBuf.data()), cbResult);
                if (isFinal) break;
            }

            BCryptCloseAlgorithmProvider(hRng, 0);
            BCryptDestroyKey(hKey); hKey = NULL;
            BCryptCloseAlgorithmProvider(hAlg, 0);

            in.close();
            out.close();

            if(!out || in.bad()) throw std::runtime_error("File output was incomplete.");
            const auto published = publishPartial(partial.path, folder, newName, !consumeInput);
            partial.path.clear();
            if(consumeInput && !FileShredder::shredFile(path.wstring(), m_shredPasses)) throw std::runtime_error("Could not remove the temporary input.");
            return published;
        } else {
            BCRYPT_ALG_HANDLE hAlg = NULL;
            if(!NT_SUCCESS(BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_AES_ALGORITHM, NULL, 0))) throw std::runtime_error("Windows cryptography operation failed.");
            if(!NT_SUCCESS(BCryptSetProperty(hAlg, BCRYPT_CHAINING_MODE, (PUCHAR)BCRYPT_CHAIN_MODE_GCM, sizeof(BCRYPT_CHAIN_MODE_GCM), 0))) throw std::runtime_error("Windows cryptography operation failed.");
            LockedBuffer keyObject;
            BCRYPT_KEY_HANDLE hKey = NULL;
            KeyHandleGuard keyGuard{hKey};
            if(!NT_SUCCESS(createLockedKey(hAlg, &hKey, keyObject, masterKey.data(), static_cast<ULONG>(masterKey.size())))) throw std::runtime_error("Windows cryptography operation failed.");
            std::ifstream in(path, std::ios::binary);

            if(!in) throw std::runtime_error("Cannot open the encrypted file.");
            char magic[8] = {0};
            in.read(magic, 8);

            const bool isV3 = in && std::memcmp(magic, MAGIC_BYTES_V3, 8) == 0;
            bool isV2 = (std::memcmp(magic, MAGIC_BYTES, 8) == 0);
            legacyFormatRead = !isV3; // older formats can't detect missing or reordered blocks
            std::vector<unsigned char> fileId(16);
            if (isV3) {
                in.read(reinterpret_cast<char*>(fileId.data()), fileId.size());
                if(!in) throw std::runtime_error("Incomplete encrypted file header.");
            }
            fs::path outName;

            if (isV2 || isV3) {
                uint32_t totalMetaSize = 0;
                in.read(reinterpret_cast<char*>(&totalMetaSize), sizeof(totalMetaSize));

                if(!in || totalMetaSize<=28 || totalMetaSize>65564) throw std::runtime_error("Invalid encrypted file header.");
                std::vector<unsigned char> metaNonce(12);
                in.read(reinterpret_cast<char*>(metaNonce.data()), metaNonce.size());

                std::vector<unsigned char> metaTag(16);
                in.read(reinterpret_cast<char*>(metaTag.data()), metaTag.size());

                uint32_t cipherLen = totalMetaSize - 28;
                std::vector<unsigned char> metaCiphertext(cipherLen);
                in.read(reinterpret_cast<char*>(metaCiphertext.data()), cipherLen);
                if(!in) throw std::runtime_error("Incomplete encrypted file header.");

                BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO metaAuth;
                BCRYPT_INIT_AUTH_MODE_INFO(metaAuth);
                metaAuth.pbNonce = metaNonce.data();
                metaAuth.cbNonce = metaNonce.size();
                metaAuth.pbTag = metaTag.data();
                metaAuth.cbTag = metaTag.size();
                std::vector<unsigned char> metaAad;
                if (isV3) {
                    metaAad = nameAad(fileId, totalMetaSize);
                    metaAuth.pbAuthData = metaAad.data();
                    metaAuth.cbAuthData = static_cast<ULONG>(metaAad.size());
                }

                std::vector<unsigned char> metaPlaintext(cipherLen);
                ULONG metaCbResult = 0;
                NTSTATUS status = BCryptDecrypt(hKey, metaCiphertext.data(), cipherLen, &metaAuth, NULL, 0, metaPlaintext.data(), metaPlaintext.size(), &metaCbResult, 0);

                if (NT_SUCCESS(status)) {
                    std::string u8Name(reinterpret_cast<char*>(metaPlaintext.data()), metaCbResult);
                    std::wstring originalName = utf8_decode(u8Name);
                    fs::path safeName(originalName);
                    if(originalName.empty() || originalName==L"." || originalName==L".." || originalName.find_first_of(L"<>:\"/\\|?*")!=std::wstring::npos || originalName.find(L'\0')!=std::wstring::npos || safeName.has_parent_path() || safeName.is_absolute()) throw std::runtime_error("Invalid original file name.");
                    outName = safeName;
                } else {
                    throw std::runtime_error("The key or encrypted file name could not be verified.");
                }
            } else {
                in.clear();
                in.seekg(0, std::ios::beg);
                // The oldest format has no name block: the output name is the input name without its extension.
                outName = path.stem();
            }

            // Hash-only mode verifies a new encrypted copy and writes nothing.
            std::unique_ptr<Sha256> hasher;
            PartialGuard partial; // declared before out, so out is closed before removal
            std::ofstream out;
            if (plaintextHash) {
                hasher = std::make_unique<Sha256>();
            } else {
                if(consumeInput && fs::exists(folder / outName)) throw std::runtime_error("The output already exists.");
                partial.path = createPartial(folder);
                out.open(partial.path, std::ios::binary);
                if(!out) throw std::runtime_error("Cannot create the recovered file.");
            }

            std::vector<unsigned char> nonce(12);
            std::vector<unsigned char> tag(16);
            uint32_t len;

            std::vector<unsigned char> inBuf(CHUNK_SIZE);
            std::vector<unsigned char> outBuf(CHUNK_SIZE);

            bool success = true;
            std::string failure = "Decryption failed. Wrong file key, or the file is damaged.";

            for (uint64_t index = 0;; index++) {
                in.read(reinterpret_cast<char*>(nonce.data()), nonce.size());
                if(in.eof() && in.gcount()==0) {
                    // v3 stops at its final chunk, so running out of data first means the file was cut short.
                    if (isV3) { success = false; failure = "The encrypted file is incomplete."; }
                    break;
                }
                if(!in) { success=false; break; }
                in.read(reinterpret_cast<char*>(tag.data()), tag.size());
                in.read(reinterpret_cast<char*>(&len), sizeof(len));

                if (!in || len > CHUNK_SIZE || (len == 0 && !isV3)) {
                    success = false;
                    break;
                }

                inBuf.resize(len);
                in.read(reinterpret_cast<char*>(inBuf.data()), len);
                if(!in) { success=false; break; }

                BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO authInfo;
                BCRYPT_INIT_AUTH_MODE_INFO(authInfo);
                authInfo.pbNonce = nonce.data();
                authInfo.cbNonce = nonce.size();
                authInfo.pbTag = tag.data();
                authInfo.cbTag = tag.size();
                bool isFinal = false;
                auto aad = chunkAad(fileId, index, false);
                if (isV3) {
                    authInfo.pbAuthData = aad.data();
                    authInfo.cbAuthData = static_cast<ULONG>(aad.size());
                }

                ULONG cbResult = 0;
                NTSTATUS status = BCryptDecrypt(hKey, inBuf.data(), len, &authInfo, NULL, 0, outBuf.data(), outBuf.size(), &cbResult, 0);
                if (isV3 && !NT_SUCCESS(status)) {
                    // Only the last chunk was sealed as final: a tag that verifies this way marks the real end.
                    aad = chunkAad(fileId, index, true);
                    BCRYPT_INIT_AUTH_MODE_INFO(authInfo);
                    authInfo.pbNonce = nonce.data();
                    authInfo.cbNonce = nonce.size();
                    authInfo.pbTag = tag.data();
                    authInfo.cbTag = tag.size();
                    authInfo.pbAuthData = aad.data();
                    authInfo.cbAuthData = static_cast<ULONG>(aad.size());
                    status = BCryptDecrypt(hKey, inBuf.data(), len, &authInfo, NULL, 0, outBuf.data(), outBuf.size(), &cbResult, 0);
                    isFinal = NT_SUCCESS(status);
                }

                if (!NT_SUCCESS(status) || (len == 0 && !isFinal)) {
                    success = false;
                    break;
                }

                if (hasher) hasher->add(outBuf.data(), cbResult);
                else out.write(reinterpret_cast<const char*>(outBuf.data()), cbResult);
                if (isFinal) {
                    if (in.peek() != std::char_traits<char>::eof()) { success = false; failure = "The encrypted file has unexpected data after its end."; }
                    break;
                }
            }

            BCryptDestroyKey(hKey); hKey = NULL;
            BCryptCloseAlgorithmProvider(hAlg, 0);

            in.close();
            if (out.is_open()) out.close();

            if (!success || !out) throw std::runtime_error(failure); // the guard removes the partial plaintext
            if (hasher) { *plaintextHash = hasher->hex(); return fs::path(); }

            const auto published = publishPartial(partial.path, folder, outName, !consumeInput);
            partial.path.clear();
            if (consumeInput) fs::remove(path);
            return published;
        }
}

void CryptoEngine::processTargetInternal(const std::wstring& targetPath, bool isEncrypt) {
    processedCount = 0;
    totalFiles = 0;

    std::vector<fs::path> files;
    try {
        fs::path p(targetPath);
        if (fs::is_directory(p)) {
            for (const auto& entry : fs::recursive_directory_iterator(p)) {
                if (entry.is_regular_file()) {
                    files.push_back(entry.path());
                }
            }
        } else if (fs::is_regular_file(p)) {
            files.push_back(p);
        } else {
            if (onFinished) onFinished(false, "Target does not exist or is inaccessible.");
            return;
        }
    } catch (const std::exception& e) {
        if (onLog) onLog(std::string("Error reading target: ") + e.what());
        if (onFinished) onFinished(false, "Failed to read target path.");
        return;
    }

    totalFiles = files.size();
    if (totalFiles == 0) {
        if (onFinished) onFinished(true, "No files found to process.");
        return;
    }

    // Electron runs file operations in separate workers, so this job is synchronous.
    {
        bool success=true;
        for (const auto& path : files) {
            if(!processFile(path, isEncrypt)) success=false;
        }
        if (onFinished) onFinished(success, success ? "Completed processing files." : "One or more files could not be processed.");
    }
}
