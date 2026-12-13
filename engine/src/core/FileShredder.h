#pragma once
#include <string>
#include <filesystem>
#include <cstdint>

class FileShredder {
public:
    struct ApprovedIdentity {
        uint64_t device=0, fileIndex=0, size=0, lastWriteFiletime=0;
    };
    enum class Status { Rejected, PartialOverwrite, OverwrittenNotDeleted, Deleted };
    struct Result {
        Status status=Status::Rejected;
        std::string message;
        bool succeeded() const { return status==Status::Deleted; }
    };
    // The approved identity is checked on the same exclusive handle
    // that is overwritten and marked for deletion. It is never re-resolved by path.
    static Result shredFileChecked(const std::wstring& path,int passes,const ApprovedIdentity& approved);
    // Best-effort name scrambling is not a guarantee of MFT/history erasure.
    static std::wstring generateRandomFilename(size_t length=16);
};
