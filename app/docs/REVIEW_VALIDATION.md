# Review fixes and validation — 2026-11-19

## Changes by review area

| Review area | Result |
| --- | --- |
| Dashboard hierarchy and empty ring | Working state, exceptions and actions replace the repeated promotional hero. No storage ring or dash legend is shown without an open volume. Create and external-open actions enter their workflows directly. |
| Wizard completion | Step-level field errors, reserved-name/size checks, confirmed/revealable passwords, required recovery/separation acknowledgements and disabled invalid creation. Completion ticks depend on actual validity. |
| Name/size and final review | Step renamed Name & size. Full destination, primary/second-volume allocations, header/directory reservations and synchronization guidance are shown. |
| Vault information | Readable paths, capacities, dates and explicit closed/open states; no retained per-container volume-type label. |
| File selections and results | Independent per-tool selections and latest results survive navigation. Clearing selection does not discard results. Successful shredding clears only removed targets from its queue. |
| Output preflight/access | Each source shows its output folder, with originals retained and collision protection explained. Completed outputs have Show in folder actions. |
| Empty file layouts | Compact drop area/empty queue and action footer fit the 1000×700 window. Source/output paths wrap; operational information uses 13–15px type. |
| File Names | Navigation badge and heading identify an educational guide to automatic filename protection. |
| Shred review | Names, full paths, individual and total sizes and 3/7-pass method appear inside the confirmation. Initial action is Review shredding; execution remains Shred files. Escape/Cancel dismiss before execution. |
| AI preview | Explicit preview notice, reduced dashboard prominence, offline guides, draft edit/copy/delete and a visible 30-draft limit without silent removal. |
| Activity | Named encryption/decryption/shredding outcomes, success/failure counts and workflow links. No filenames/paths or volume-specific vault history. Old generic file records are labelled as lacking an operation type. |
| Storage settings | Clearly read-only destination with Copy path/Open folder, direct external-vault selection and synchronization explanation. |
| Security/recovery | File-key create/verify, encrypted portable backup/restore, key/password/Windows-account dependencies, replacement acknowledgement and versioned container recovery. |
| About/help | Application/backend/Electron/container versions, copyable version info and an offline user/recovery guide. |
| Modal accessibility | Shared portal dialog, background inertness, focus containment/restoration, Escape behavior, busy-state control disabling and accessible dialog names. |
| Selected controls/tabs | Pressed state for mutually exclusive button groups; settings tabs have roving focus, arrow/Home/End keys and associated hidden panels. |
| Inputs/notifications | Stronger input boundaries and focus styles; success/warning/error notices, persistent errors/warnings and durable inline errors/results. |
| Navigation | Fresh page headings reset/focus on navigation. Shorter sidebar keeps all destinations available at 1000×700. |
| Deniability | Separate volumes is the product label, with explicit limits. Type flags and volume-specific historical records are purged from active app preferences. No claim is made to erase external traces/backups or prove deniability. |
| Renderer boundary | Node integration disabled; context isolation and renderer sandbox enabled; allowlisted preload methods strip IPC event objects. Content policy, navigation/window guards and validated main-process requests are in place. |
| Additional requests | Removed workspace/local-control slogans and accent picker; green is fixed. Added exact-name-confirmed vault deletion with active/changed-target guards and Recycle Bin handling. |

## Evidence

- Production TypeScript/Vite build and ESLint pass.
- Node tests cover file integrity, damaged data, both overwrite methods, bridge validation, wizard validation, external discovery/deletion guards and authenticated key backup/restore. The key test decrypts a known file after restoring into a fresh key directory and proves bad passwords/PINs/damaged backups leave the current key unchanged.
- All native CTest targets pass, including mounted files and primary/second-volume integration cases.
- Real Electron tests verify all pages, actual IPC/engine operations, independent selections/results, output reveal, direct wizard entry, invalid wizard blocking, both passwords and isolation/persistence, external vault selection, mounted-delete rejection, exact-name deletion, key setup/verify/backup/restore dialogs, draft lifecycle, fixed accent, accessible settings tabs, modal focus/Escape/restoration, Chromium's accessible dialog name and 1000×700/800/620 layouts. Renderer errors: none.
- Screenshots under `tests/screenshots/review-*.png` were captured after painted frames and reviewed. Earlier capture attempts exposed hidden-window frame lag; the test now explicitly shows the window, disables test-only background throttling and waits for fonts/paint.
- Native picker/reveal/Recycle Bin endpoints are stubbed to disposable files in the automated desktop suite. No personal container was deleted. Tests isolate key PIN settings too; the user's key/registry PIN is untouched.

## Limits and rollback

This does not certify forensic deniability, perform an independent cryptographic audit, or certify every screen reader. Automated accessibility uses focus checks and Chromium's accessibility tree. Key migration is tested using fresh directories under one Windows account; verify a known-file decryption on the actual destination account/PC before relying on a transferred setup. The existing per-file format still authenticates blocks rather than the complete ordered stream.

The pre-review copy is `backups/before-review-20261119-145910`, including built frontend/backend and a SHA-256 manifest. `RESTORE.md` and `RESTORE-PREVIOUS.ps1` provide rollback without modifying personal vaults, keys or preferences. Prior snapshots can contain older behavior; the new privacy handling cannot remove records from external or earlier backups.
