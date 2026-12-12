<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/public/auracrypt-logo-white.svg">
  <img alt="AuraCrypt" src="app/public/auracrypt-logo-black.svg" height="56">
</picture>

### Encrypted vaults and file encryption for Windows.

Open a vault as a drive, encrypt files in place and shred what you no longer need.<br>
Works offline. No account. Free and open source.

[![Latest release](https://img.shields.io/github/v/release/ameeralawadi/AuraCrypt?label=release&color=087f67)](https://github.com/ameeralawadi/AuraCrypt/releases/latest)
[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0--or--later-087f67)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-3ad2ad)](#install)

[**Download**](https://github.com/ameeralawadi/AuraCrypt/releases/latest) · [Features](#features) · [Security](#security) · [Build from source](#build-from-source) · [User guide](app/docs/help.html)

<br>

https://github.com/user-attachments/assets/3c3ff55f-0d29-4063-9372-b18230006a29

</div>

## Features

| | |
| --- | --- |
| **Vaults that open as a drive** | A vault is one encrypted file. Enter its password and it appears as drive `V:` in File Explorer; lock it and it's an unreadable file again. |
| **File encryption** | Drop files in. Each gets an encrypted copy beside the original under a random name, so the file name is protected too. Existing files are never overwritten. |
| **Shredding** | Overwrite files with 3 or 7 passes after a full review of names, locations and total size. |
| **Key backup and recovery** | Back up your file key to a password-protected `.acbackup` and restore it on a new installation. Imports are verified before anything is replaced. |
| **Offline assistant** | A built-in helper answers questions about vaults, keys and recovery. It runs entirely on your PC. |
| **Private activity log** | Shows what ran and whether it worked, without recording file names, paths or which vaults you opened. |
| **Signed updates, off by default** | AuraCrypt only checks for updates if you turn it on, and installs only updates signed by the project's release key. |

<table>
  <tr>
    <td colspan="2"><img src="app/docs/screenshots/dashboard.png" alt="AuraCrypt dashboard"></td>
  </tr>
  <tr>
    <td><img src="app/docs/screenshots/vaults.png" alt="Vaults page"></td>
    <td><img src="app/docs/screenshots/encrypt.png" alt="Encrypt files page"></td>
  </tr>
</table>

## Install

1. Download `AuraCrypt-Setup-<version>.exe` from the [latest release](https://github.com/ameeralawadi/AuraCrypt/releases/latest).
2. Run it. The installer also sets up [WinFsp](https://winfsp.dev/), the driver that lets a vault appear as a drive.
3. Open AuraCrypt and follow the three setup steps: create your file key, back it up, create a vault.

> [!NOTE]
> The installer is not code-signed yet, so Windows SmartScreen may show a warning. Choose **More info → Run anyway** if you downloaded it from this repository's Releases page.

## Security

| | |
| --- | --- |
| **Vault contents** | AES-256-XTS, sector by sector |
| **Vault passwords** | Argon2id (3 passes, 64 MiB, 4 lanes) derives the key that unlocks an AES-GCM authenticated header |
| **Encrypted files** | AES-GCM in authenticated chunks, including the original file name |
| **File key** | Protected by your Windows account (DPAPI); portable backups are password-encrypted |
| **Updates** | Ed25519-signed; unsigned or altered updates are refused |
| **Crypto implementation** | Windows CNG (`bcrypt`) and the Argon2 reference implementation |

**Know the limits.** AuraCrypt protects data at rest. It can't protect a PC that is already compromised while a vault is open.
- Vault passwords can't be reset. A file-key backup doesn't cover them.
- A vault with two passwords keeps two file sets apart. That is not a guarantee of forensic deniability.
- Shredding can't reach copies kept by SSD wear-levelling, snapshots, sync services or backups.
- Only one vault can be open at a time, always on `V:`.

Found a vulnerability? Please report it privately through **Security → Report a vulnerability** on this repository rather than opening a public issue.

## Build from source

The repository has two parts that must stay side by side:

```
AuraCrypt/
├── app/      Electron + React interface, installer, tests
└── engine/   C++ encryption engine on WinFsp
```

**Requirements:** Windows 10 or 11, Node.js with npm, Visual Studio 2022 with the C++ workload and Windows SDK, CMake, [WinFsp](https://winfsp.dev/), and Python 3 for the engine tests.

```powershell
cd app
npm install
npm start
```

`npm start` builds the engine and the interface, then launches the app. Set `CMAKE_PATH` if CMake isn't found automatically.

### Tests

```powershell
npm run lint
npm test
```

`npm test` builds the engine, runs the Node tests for the main process, IPC and services, then runs the engine tests, including vaults mounted on `V:`. Close any open vault first so `V:` is free. Tests use generated data and their own key and profile folders; they never touch your vaults or keys. File pickers, Explorer reveal and the Recycle Bin are replaced with test fixtures, and there is no automated test of the rendered interface.

More detail: [vault validation](app/docs/VAULT_VALIDATION.md) · [review fixes and validation](app/docs/REVIEW_VALIDATION.md)

<details>
<summary><strong>Releasing an update (maintainers)</strong></summary>

<br>

Installed copies only accept updates signed with the private key in `%USERPROFILE%\.auracrypt-signing\update-private-key.pem`. It is not in this repository and is protected by a passphrase. Keep a backup of the file and remember the passphrase: without both, installed copies can't be updated any more. If the key was made before passphrases were required, run `node installer/update-signing.cjs protect` once.

A second key, made with `create-backup`, is trusted too. It belongs on an offline drive. If the first key or its passphrase is ever lost, copy the backup to `update-private-key.pem` in that folder and release as usual.

1. Raise `version` in `package.json` and commit everything, in both the app and the engine.
2. Run `npm run dist:installer -- --release` and type the passphrase. It builds `AuraCrypt-Setup-<version>.exe` and signs it into `update.json`, both in `installer/out/setup`.
3. Create a GitHub release with the tag `v<version>` and attach both files.

Without `--release`, the installer is an unsigned test build that installed copies refuse as an update.

</details>

## License

AuraCrypt is free software under the [GNU General Public License v3.0 or later](LICENSE).

It bundles third-party components under their own licenses: the Argon2 reference implementation (`engine/vendor/argon2`), the offline assistant model (`app/assistant-model`, Apache 2.0), the Inter and Geist fonts (SIL Open Font License) and the WinFsp installer.
