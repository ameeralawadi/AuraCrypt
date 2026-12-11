# AuraCrypt

Windows desktop application for encrypted vaults and selected-file encryption, decryption and shredding. The interface is Electron with React and TypeScript; the encryption engine is C++ on WinFSP.

## Install

Download `AuraCrypt-Setup-<version>.exe` from the [Releases](https://github.com/ameeralawadi/AuraCrypt/releases) page. Installers are not code-signed yet, so Windows SmartScreen may warn before it runs.

## Build from source

The repository has two parts: `app/` (Electron interface, installer and tests) and `engine/` (the C++ encryption engine). Keep them side by side.

Requirements: Windows 10 or 11, Node.js with npm, Visual Studio 2022 with C++ and the Windows SDK, CMake, [WinFSP](https://winfsp.dev/) and Python 3 for the native regression tests.

```powershell
cd app
npm install
npm start
```

`npm start` builds the engine and the interface, then launches the app. `CMAKE_PATH` can override the discovered CMake executable.

## Use

- **Vault:** create a validated Standard or Separate volumes container; passwords must have at least 12 characters and be confirmed. Either password opens its matching file set. **Open existing vault** supports containers from other folders. Save files before closing a volume. Delete requires the exact vault name and moves the whole closed container to the Recycle Bin.
- **Encrypt / Decrypt:** create or restore the Windows-protected file key under Settings → Security. Selected files are retained per tool during the session. Outputs appear beside originals, never overwrite existing files, and can be revealed through persistent results. File encryption also protects the original filename.
- **File Names:** clearly labelled guide to filename protection, rather than a separate operation.
- **Shredding:** choose 3 or 7 passes, review filenames/full locations/total size/method and type SHRED. Removal is irreversible; SSDs, snapshots and backups can retain copies.
- **Settings:** Dark/Light/System appearance with a fixed green accent; extension visibility; vault folder change/reveal; practical file-key creation/verification/password-protected backup/restore; compatibility and recovery guidance; versions and offline documentation.
- **AI Assistant:** prominently labelled preview with offline guides and editable/deletable question drafts. No API is connected. The 30-draft limit blocks new saves rather than removing older drafts.
- **Activity:** operation type and success/failure counts, with routes to results and retry guidance. Current history omits file paths, filenames, vault types and vault opening records. Earlier volume flags/history are removed from active app preferences; no erasure of external records or older backups is claimed.

Only one volume can be open, on V:. New containers use version 2, AES-256-XTS sectors and Argon2id/AES-GCM-authenticated headers. Version 1 containers open read-only: recover their files, create a version 2 container and copy them in. Separate volumes provide password-based separation, not a guarantee of forensic deniability.

The default destination can be inside OneDrive or another synchronized folder. File processing does not disable that provider's synchronization/backup behavior. Close containers before moving, copying or synchronizing them. `AURACRYPT_VAULT_DIR` selects an exclusive test/development directory.

## Recovery

Back up the file key before relying on encrypted files. The encrypted `.acbackup` format needs its backup password and original desktop PIN, if one was enabled. On another installation, restore the matching key, verify it and decrypt a known file to check recovery. Imports authenticate before replacement and archive the previous Windows-protected key. Back up the current key before replacing it; files encrypted with it still need it. A file-key backup cannot reset a vault password.

[User guide](docs/help.html) · [Review fixes and validation](docs/REVIEW_VALIDATION.md) · [Vault validation](docs/VAULT_VALIDATION.md)

## Verify

Close V: before tests. Tests use disposable data and isolated key/profile directories; they never restore or delete a personal vault/key.

```powershell
npm run lint
npm run build
npm test
```

`npm test` builds the engine, runs the Node tests for the main process, IPC and services, then runs the engine tests, including mounted WinFSP vaults on V:. Native picker, file-reveal and Recycle Bin boundaries are replaced with test fixtures. There is no automated test of the rendered interface. Cross-account/device key recovery is implemented, but automated recovery tests use fresh key directories under the current Windows account.

## Release an update (maintainers)

Installed copies only accept updates signed with the private key in `%USERPROFILE%\.auracrypt-signing\update-private-key.pem`. It is not in this repository and is protected by a passphrase. Keep a backup of the file and remember the passphrase: without both, installed copies can't be updated any more. If the key was made before passphrases were required, run `node installer/update-signing.cjs protect` once.

A second key, made with `create-backup`, is trusted too. It belongs on an offline drive, not on this PC. If the first key or its passphrase is ever lost, copy the backup to `update-private-key.pem` in that folder and release as usual.

1. Raise `version` in `package.json` and commit everything, in both the app and the engine.
2. Run `npm run dist:installer -- --release` and type the passphrase. It builds `AuraCrypt-Setup-<version>.exe` and signs it into `update.json`, both in `installer/out/setup`.
3. Create a GitHub release with the tag `v<version>` and attach both files.

Without `--release`, the installer is an unsigned test build that installed copies refuse as an update.

## License

AuraCrypt is free software under the [GNU General Public License v3.0 or later](LICENSE). It bundles the Argon2 reference implementation (`engine/vendor/argon2`), the offline assistant model (`assistant-model`, Apache 2.0), the Inter and Geist fonts (SIL Open Font License) and the WinFSP installer, each under its own license.
