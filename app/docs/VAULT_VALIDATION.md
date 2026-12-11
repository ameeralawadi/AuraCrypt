# Vault repair and validation — 2026-11-19

## Completed workflow

- [x] Trace renderer → Electron IPC → C++ command handler → sector engine → WinFSP callbacks.
- [x] Reproduce failures before fixes: out-of-bounds writes, existing-vault overwrite, lost descendants after folder rename, Windows denial of edit access, split backend JSON, optimistic failed-mount status, debugger-dependent launch.
- [x] Fix the causes and retain executable regression coverage.
- [x] Build and run tests against real Windows mounted drives and actual Electron.
- [x] Record compatibility behavior and verification limits.

## Changes

- A native Windows CNG XTS-AES provider with checked 4096-byte data units and 8-byte sector numbers replaces the invalid chaining-mode setup. Version 2 generates independent random keys for both volumes and protects each header with Argon2id + AES-GCM.
- Primary and hidden volumes have separate non-overlapping bounds. Sector reads/writes validate bounds, buffer sizes and crypto/I/O results. Creation cannot overwrite an existing filename.
- The filesystem propagates failed I/O, checks directory records and extents before mounting, reserves a larger bounded metadata region, checks directory-table capacity, and reports actual capacity. File growth allocates within the selected volume, relocates with bounded memory, preserves existing data, and zero-fills gaps/extensions.
- Directory rename updates descendants and open handles. Create/edit/overwrite/truncate/delete/flush/remount paths are exercised. File attributes and timestamps are retained in new metadata.
- The WinFSP security descriptor grants the current Windows user and SYSTEM full access. The old POSIX uid=0 mapping denied FILE_WRITE_EA and blocked common read/write opens by the current user.
- Mount switching stops and flushes the old filesystem before reusing the crypto context. Failed mounts do not appear active. Mounted state includes which volume is open and whether it is read-only.
- Electron runs the freshly built engine directly in vault-only mode, buffers complete UTF-8 JSON lines, validates form inputs, encodes command fields so delimiters/newlines/Unicode passwords survive, removes password logging, and requests graceful unmount on shutdown. An initial status snapshot handles renderer/startup timing.
- Open Vault automatically selects primary versus hidden from the supplied password. Failed passwords leave the dialog open. Explorer access and actual file statistics are exposed. The vault storage path is selected in the main process rather than through renderer environment variables.
- The C++ source no longer depends on stale Qt/OpenSSL paths or an external diagnostic project. npm provides backend build/test and desktop smoke commands. Vite resolves the physical project directory so the old C: compatibility junction remains usable.
- Source backup before engine changes: `../engine/backups/before-vault-fixes-20261119.zip`.

## Validation performed

`npm test` rebuilds and runs three Node bridge regressions plus four CTest groups: two native sector/creation checks, a real mounted-filesystem regression, and six integration scenarios. The integration scenarios cover:

1. Editing across sector boundaries, growing around another file, truncate/regrow, zero-filled gaps, folder rename with descendants, delete, cross-volume move, 400 long-name files, remount persistence and directory enumeration.
2. A known legacy prototype fixture recovered through a read-only mounted drive, with the entire container SHA-256 unchanged afterwards.
3. Valid generated PNG, JPEG, BMP, GIF, TIFF, WAV and ZIP, Unicode text, empty files and an unaligned binary file larger than 16 MiB. Files are compared with SHA-256 in both volumes after a fresh backend process. Windows System.Drawing decodes all five images directly from mounted hidden storage; WAV and ZIP are parsed from the drive too.
4. Wrong passwords, wrong explicitly selected volume, duplicate creation, malformed commands, and subsequent backend responsiveness. Test passwords include Unicode, pipes, percent characters and newlines.
5. Standard-vault full capacity, actual byte/file statistics and persistence after backend restart.
6. A changed authenticated header rejected without rewriting the container.

`npm run test:ui` uses the real compiled renderer, main process and backend with a separate test profile. It creates a deniable vault through wizard controls, opens it with the primary password, writes a primary-only file, closes it through the UI, and opens it from the same Open Vault button with the hidden password. The backend and UI identify hidden mode, and the primary-only file is absent there. The test also verifies that an incorrect password produces an inline error and allows retrying successfully. It checks renderer errors and saves `tests/ui-smoke-result.json`.

Frontend TypeScript/Vite build and ESLint pass. Vite still reports its existing large-bundle warning, and npm reports the existing electron_mirror configuration warning. These do not fail the build or the functional tests.

## Compatibility and limits

- Legacy prototype data is not re-encrypted automatically. It uses its original CBC-based sector behavior solely for read-only recovery; failed/damaged indexes are not initialized or overwritten. Actual user vault files were not used in the tests.
- Version 2 is incompatible with older executables, so the Electron app deliberately loads only the repaired build-vault engine.
- These checks establish the tested normal file flows; they are not a claim of perfection across every Windows application, device failure, forced power loss or adversarially corrupted container. The custom filesystem has a bounded directory table and no full transactional journal. It does not implement every NTFS feature (for example hard links or alternate data streams).
- XTS sector content itself is not authenticated; header authentication is not full-container tamper authentication. No independent cryptographic audit was performed.
- Separate-password access and isolation are verified. Formal forensic plausible deniability is not established: sparse allocation, capacities and local UI metadata can reveal information. Do not interpret the Deniable label as a proof of forensic invisibility.
- General standalone file encryption/shredding, packaging, and unrelated unfinished application pages were outside this vault repair.
