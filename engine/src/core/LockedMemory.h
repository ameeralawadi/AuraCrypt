#pragma once
#include <cstddef>
#include <vector>
#include <windows.h>
#include <bcrypt.h>

// Memory for key material that Windows must never write to the page file.
// VirtualLock keeps the pages in RAM; release() wipes them before they are freed.
// Locking is best effort: if Windows refuses (working-set quota), the buffer still works, only unlocked.
class LockedBuffer {
public:
    LockedBuffer() = default;
    ~LockedBuffer() { release(); }
    LockedBuffer(const LockedBuffer&) = delete;
    LockedBuffer& operator=(const LockedBuffer&) = delete;

    bool allocate(size_t size) {
        release();
        m_data = static_cast<unsigned char*>(VirtualAlloc(nullptr, size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE));
        if (!m_data) return false;
        m_size = size;
        m_locked = VirtualLock(m_data, size) != 0;
        return true;
    }
    void release() {
        if (!m_data) return;
        SecureZeroMemory(m_data, m_size);
        if (m_locked) VirtualUnlock(m_data, m_size);
        VirtualFree(m_data, 0, MEM_RELEASE);
        m_data = nullptr; m_size = 0; m_locked = false;
    }
    unsigned char* data() const { return m_data; }
    size_t size() const { return m_size; }
    bool locked() const { return m_locked; }

private:
    unsigned char* m_data = nullptr;
    size_t m_size = 0;
    bool m_locked = false;
};

// Pins the pages of an existing key buffer (for example a std::vector) in RAM.
// Small heap keys can share a page and locks are not counted, so these pages are never unlocked: wipeKey only wipes.
inline void lockKeyPages(const std::vector<unsigned char>& key) { if (!key.empty()) VirtualLock(const_cast<unsigned char*>(key.data()), key.size()); }
inline void wipeKey(std::vector<unsigned char>& key) { if (!key.empty()) SecureZeroMemory(key.data(), key.size()); }

// Wipes a plaintext or secret buffer (vector or string) when it leaves scope, also when an exception unwinds.
// Declare it after the buffer so it runs before the buffer is freed.
template <typename Buffer> struct WipeGuard {
    Buffer& buffer;
    ~WipeGuard() { if (!buffer.empty()) SecureZeroMemory(&buffer[0], buffer.size() * sizeof(buffer[0])); }
};
template <typename Buffer> WipeGuard(Buffer&) -> WipeGuard<Buffer>;

// Destroys a CNG key before its locked key object is released, also when an exception unwinds.
// Declare it after the LockedBuffer so it is destroyed first.
struct KeyHandleGuard {
    BCRYPT_KEY_HANDLE& key;
    ~KeyHandleGuard() { if (key) { BCryptDestroyKey(key); key = nullptr; } }
};

// Creates a CNG key whose key object (the expanded key schedule) lives in locked memory instead of CNG's own heap.
inline NTSTATUS createLockedKey(BCRYPT_ALG_HANDLE algorithm, BCRYPT_KEY_HANDLE* key, LockedBuffer& object, const unsigned char* secret, ULONG secretSize) {
    DWORD objectLength = 0, written = 0;
    NTSTATUS status = BCryptGetProperty(algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&objectLength), sizeof(objectLength), &written, 0);
    if (status < 0) return status;
    if (!object.allocate(objectLength)) return static_cast<NTSTATUS>(0xC0000017L); // STATUS_NO_MEMORY
    return BCryptGenerateSymmetricKey(algorithm, key, object.data(), objectLength, const_cast<PUCHAR>(secret), secretSize, 0);
}
