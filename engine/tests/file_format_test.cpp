// File-encryption format tests with a fixed, public test key (never a real user key).
// Usage: file_format_test <legacy v2 fixture>
#include "core/CryptoEngine.h"
#include <windows.h>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

namespace fs = std::filesystem;
static void check(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
static const size_t MiB = 1024 * 1024;

static std::vector<unsigned char> testKey() {
    std::vector<unsigned char> key(32);
    for (int i = 0; i < 32; i++) key[i] = static_cast<unsigned char>(i);
    return key;
}

// Runs one encrypt or decrypt job that writes its output into out and leaves the input in place.
static bool runJob(const fs::path& file, bool encrypt, const fs::path& out, bool* legacy = nullptr) {
    CryptoEngine engine(testKey());
    try {
        if (encrypt) engine.encryptFileTo(file, out);
        else engine.decryptFileTo(file, out);
    } catch (const std::exception&) {
        return false;
    }
    if (legacy) *legacy = engine.legacyFormatRead;
    return true;
}

static void writeAll(const fs::path& path, const std::string& bytes) {
    std::ofstream out(path, std::ios::binary);
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    check(static_cast<bool>(out), "writing a generated file failed");
}
static std::string readAll(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}
static std::string generated(size_t size, unsigned seed) {
    std::string bytes(size, '\0');
    for (size_t i = 0; i < size; i++) bytes[i] = static_cast<char>((i * 131 + seed * 7 + (i >> 12)) & 0xff);
    return bytes;
}

// The only file in a folder: the engine names encrypted outputs randomly.
static fs::path onlyFile(const fs::path& folder) {
    fs::path found;
    int count = 0;
    for (const auto& entry : fs::directory_iterator(folder)) { found = entry.path(); count++; }
    check(count == 1, "expected exactly one file in the job folder");
    return found;
}
static fs::path freshFolder(const fs::path& folder) {
    fs::remove_all(folder);
    fs::create_directories(folder);
    return folder;
}

// Each job reads its input from folder and writes into a separate, empty folder/out.
static fs::path jobFolders(const fs::path& folder) {
    freshFolder(folder);
    return freshFolder(folder / L"out");
}

static std::string encrypt(const fs::path& folder, const std::wstring& name, const std::string& content) {
    const auto out = jobFolders(folder);
    writeAll(folder / name, content);
    check(runJob(folder / name, true, out), "encryption failed");
    return readAll(onlyFile(out));
}

// Start offset of every chunk record in a v3 file; the first one is where the header ends.
static std::vector<size_t> chunkStarts(const std::string& file) {
    check(file.size() >= 28 && std::memcmp(file.data(), "AMORI03\0", 8) == 0, "encryption did not write format v3");
    uint32_t nameBlock = 0;
    std::memcpy(&nameBlock, file.data() + 24, 4);
    size_t at = 28 + nameBlock;
    std::vector<size_t> starts;
    while (at < file.size()) {
        starts.push_back(at);
        uint32_t len = 0;
        std::memcpy(&len, file.data() + at + 28, 4);
        at += 32 + len;
    }
    check(at == file.size(), "chunk records do not end at the end of the file");
    return starts;
}
static std::string chunk(const std::string& file, const std::vector<size_t>& starts, size_t i) {
    const size_t end = i + 1 < starts.size() ? starts[i + 1] : file.size();
    return file.substr(starts[i], end - starts[i]);
}

static void expectDecrypts(const fs::path& folder, const std::string& encrypted, const std::wstring& name, const std::string& content, bool expectLegacy = false) {
    const auto out = jobFolders(folder);
    writeAll(folder / L"input.AuraCrypt", encrypted);
    bool legacy = !expectLegacy;
    check(runJob(folder / L"input.AuraCrypt", false, out, &legacy), "a valid file did not decrypt");
    check(onlyFile(out) == out / name, "decryption did not restore the original name");
    check(readAll(out / name) == content, "decrypted content differs");
    check(legacy == expectLegacy, "legacy format was reported wrongly");
}
static void expectRejected(const fs::path& folder, const std::string& encrypted, const char* what) {
    const auto out = jobFolders(folder);
    writeAll(folder / L"tampered.AuraCrypt", encrypted);
    if (runJob(folder / L"tampered.AuraCrypt", false, out)) throw std::runtime_error(what);
    check(fs::is_empty(out), "a rejected file left an output behind");
}

// The --file-job-v2 API: inputs stay untouched, outputs land only in the given folder, verify writes nothing,
// and a rejected file leaves nothing behind.
static void readOnlyJobs(const fs::path& root) {
    const auto source = freshFolder(root / L"source"), out = freshFolder(root / L"out");
    const auto content = generated(16 * MiB + 5, 4);
    writeAll(source / L"report.docx", content);
    CryptoEngine engine(testKey());
    const auto encrypted = engine.encryptFileTo(source / L"report.docx", out);
    check(readAll(source / L"report.docx") == content, "encryption changed its input");
    check(onlyFile(source) == source / L"report.docx", "encryption wrote beside its input");
    check(onlyFile(out) == encrypted && encrypted.extension() == L".AuraCrypt", "encryption did not create exactly one output");

    const auto decrypted = engine.decryptFileTo(encrypted, out);
    check(decrypted == out / L"report.docx" && readAll(decrypted) == content, "read-only decryption differs");
    check(fs::exists(encrypted), "decryption removed its input");
    const auto second = engine.decryptFileTo(encrypted, out);
    check(second == out / L"report (decrypted 1).docx" && readAll(second) == content, "a second decryption replaced the first");
    check(readAll(decrypted) == content, "a second decryption changed the first output");

    writeAll(source / L"abc.txt", "abc");
    const auto abc = engine.encryptFileTo(source / L"abc.txt", out);
    check(engine.plaintextSha256(abc) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "verification hash is wrong");

    auto damaged = readAll(encrypted);
    damaged[damaged.size() - 5] ^= 1;
    const auto bad = freshFolder(root / L"bad");
    writeAll(bad / L"damaged.AuraCrypt", damaged);
    bool rejected = false;
    try { engine.decryptFileTo(bad / L"damaged.AuraCrypt", bad); } catch (const std::exception&) { rejected = true; }
    check(rejected && onlyFile(bad) == bad / L"damaged.AuraCrypt", "a rejected read-only decryption left an output behind");
    rejected = false;
    try { engine.plaintextSha256(bad / L"damaged.AuraCrypt"); } catch (const std::exception&) { rejected = true; }
    check(rejected, "verification accepted a damaged file");
}

int wmain(int argc, wchar_t** argv) {
    const fs::path root = fs::temp_directory_path() / ("auracrypt-format-" + std::to_string(GetCurrentProcessId()));
    try {
        check(argc == 2, "usage: file_format_test <legacy v2 fixture>");
        fs::create_directories(root);
        const auto work = root / L"work";

        // Round trips at the chunk edges; an empty file is one empty final chunk.
        for (size_t size : {size_t(0), size_t(1), 16 * MiB, 16 * MiB + 1}) {
            const auto content = generated(size, 1);
            const auto file = encrypt(work, L"edge.bin", content);
            check(chunkStarts(file).size() == (size > 16 * MiB ? 2u : 1u), "unexpected chunk count");
            expectDecrypts(work, file, L"edge.bin", content);
        }

        // Two files of three chunks each (16 + 16 + 8 MiB) under the same key.
        const auto contentA = generated(40 * MiB, 2), contentB = generated(40 * MiB, 3);
        const auto a = encrypt(work, L"invoice.pdf", contentA), b = encrypt(work, L"notes.txt", contentB);
        const auto sa = chunkStarts(a), sb = chunkStarts(b);
        check(sa.size() == 3 && sb.size() == 3, "expected three chunks");
        const auto header = a.substr(0, sa[0]);
        const auto a0 = chunk(a, sa, 0), a1 = chunk(a, sa, 1), a2 = chunk(a, sa, 2);

        // CRYPTO-001: cut, reordered, duplicated, spliced or extended files must fail and leave nothing behind.
        expectRejected(work, a.substr(0, sa[1]), "truncation after the first chunk was accepted");
        expectRejected(work, a.substr(0, sa[2]), "truncation after the second chunk was accepted");
        expectRejected(work, header, "a header without chunks was accepted");
        expectRejected(work, header + a1 + a0 + a2, "swapped chunks were accepted");
        expectRejected(work, header + a0 + a0 + a1 + a2, "a duplicated chunk was accepted");
        expectRejected(work, header + a0 + chunk(b, sb, 1) + a2, "a chunk from another file was accepted");
        expectRejected(work, a + "x", "data after the final chunk was accepted");
        expectRejected(work, a.substr(0, sa[1] + 100), "truncation inside a chunk was accepted");
        auto otherId = a; otherId[8] ^= 1;
        expectRejected(work, otherId, "a changed file ID was accepted");
        auto relabelled = a; relabelled[6] = '2';
        expectRejected(work, relabelled, "a v3 file relabelled as v2 was accepted");
        // V1: file A's name block on file B's data must fail.
        expectRejected(work, header + b.substr(sb[0]), "a name block moved onto another file's data was accepted");

        // Untouched files still decrypt to their own names and contents.
        expectDecrypts(work, a, L"invoice.pdf", contentA);
        expectDecrypts(work, b, L"notes.txt", contentB);

        // Genuine v2 output from the engine before format v3 stays readable, and is reported as legacy.
        expectDecrypts(work, readAll(argv[1]), L"legacy.txt", "Legacy v2 content\n", true);

        readOnlyJobs(root);

        fs::remove_all(root);
        std::cout << "PASS file format v3" << std::endl;
        return 0;
    } catch (const std::exception& error) {
        std::error_code ignored;
        fs::remove_all(root, ignored);
        std::cerr << "FAIL file format: " << error.what() << std::endl;
        return 1;
    }
}
