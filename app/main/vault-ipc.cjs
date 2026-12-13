const { app, ipcMain, shell, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const { randomUUID } = require("node:crypto");
const { createVaultLibrary, writeFileAtomic } = require("../vault-library.cjs");
const { getWindow, deliver, authorized, checkSender } = require("./window.cjs");
const { state, secretBytes, wipe, secretCommand, send } = require("./backend.cjs");
const defaultVaultDirectory = path.join(app.getPath("documents"), "AuraCryptVaults");
const vaultFoldersPath = path.join(app.getPath("userData"), "vault-folders.json");
function uniqueFolders(values) {
  const seen = new Set();
  const folders = [];
  for (const value of values) {
    if (typeof value !== "string" || !value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    folders.push(value);
  }
  return folders;
}
function readSavedVaultFolders() {
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultFoldersPath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    for (const entry of parsed)
      if (typeof entry !== "string" || !path.isAbsolute(entry)) return [];
    return uniqueFolders(parsed);
  } catch {
    return [];
  }
}
let savedVaultFolders = process.env.AURACRYPT_VAULT_DIR ? [] : readSavedVaultFolders();
let vaultDirectory =
  process.env.AURACRYPT_VAULT_DIR || savedVaultFolders[0] || defaultVaultDirectory;
// Counts characters, not bytes. Text that isn't valid UTF-8 counts as 0, so it is refused.
function characterCount(bytes) {
  try {
    return [...new TextDecoder("utf-8", { fatal: true }).decode(bytes)].length;
  } catch {
    return 0;
  }
}
const defaultVaultDirectories = [
  defaultVaultDirectory,
  process.env.USERPROFILE &&
    path.join(process.env.USERPROFILE, "Documents", "AuraCryptVaults"),
  "C:\\AuraCryptVaults",
].filter(Boolean);
const directories = process.env.AURACRYPT_VAULT_DIR
  ? [vaultDirectory]
  : uniqueFolders([
      vaultDirectory,
      ...savedVaultFolders,
      ...defaultVaultDirectories,
    ]);
const library = createVaultLibrary({
  directories,
  registryPath: path.join(app.getPath("userData"), "vault-library.json"),
  trash: (file) => shell.trashItem(file),
});
function listVaults() {
  return library.list(state.mounted);
}
ipcMain.handle("vault-state", (event) =>
  authorized(event) ? { online: state.online, vaultDirectory, mounted: state.mounted } : null,
);
ipcMain.on("vault-create", (event, args) => {
  const primary = secretBytes(args?.primaryPassword), hidden = secretBytes(args?.hiddenPassword);
  try {
    if (!authorized(event)) return;
    if (state.pendingCreate || state.pendingMount || state.quitting)
      throw new Error("Another vault operation is in progress.");
    const name = typeof args?.name === "string" ? args.name.trim() : "";
    if (
      !name ||
      name.length > 120 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
      /[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    )
      throw new Error("Enter a valid vault name without path separators.");
    if (!Number.isInteger(args.sizeGB) || args.sizeGB < 1 || args.sizeGB > 500)
      throw new Error("Choose a vault size between 1 and 500 GB.");
    if (!primary || primary.length === 0 || primary.includes(0))
      throw new Error("Enter a primary password without null characters.");
    if (
      args.isDeniable &&
      (!hidden ||
        hidden.length === 0 ||
        hidden.equals(primary) ||
        hidden.includes(0))
    )
      throw new Error(
        "Enter a different second password without null characters.",
      );
    // New vaults only: a copied vault file can be attacked offline. Existing vaults keep opening with their passwords.
    if (characterCount(primary) < 12 || (args.isDeniable && characterCount(hidden) < 12))
      throw new Error("Use a vault password of at least 12 characters.");
    try {
      if (!fs.existsSync(vaultDirectory))
        fs.mkdirSync(vaultDirectory, { recursive: true });
    } catch {
      throw new Error(
        "The vault folder is unavailable: reconnect its drive or choose another in Settings > Storage.",
      );
    }
    const fullPath = path.join(vaultDirectory, name + ".vault");
    if (fs.existsSync(fullPath))
      throw new Error(
        "A vault with that name already exists. Choose another name.",
      );
    // Built before the busy flag is set: encoding can throw (for example on an invalid path), and the flag must not stick.
    const command = secretCommand("create_vault_v2|", [
      fullPath,
      args.sizeGB,
      args.isDeniable ? "true" : "false",
      primary,
      args.isDeniable ? hidden : "",
      "",
    ]);
    state.pendingCreate = fullPath;
    if (!send(command, "vault_created")) state.pendingCreate = "";
  } catch (error) {
    deliver({
      action: "vault_created",
      success: false,
      message: error.message,
    });
  } finally {
    wipe(primary, hidden);
  }
});
ipcMain.on("vault-mount", (event, args) => {
  const password = secretBytes(args?.password);
  try {
    if (authorized(event)) mountVault(args, password);
  } catch (error) {
    deliver({ action: "vault_mounted", success: false, message: error.message });
  } finally {
    wipe(password);
  }
});
function mountVault(args, password) {
  if (state.pendingMount || state.pendingCreate || state.quitting) {
    deliver({
      action: "vault_mounted",
      success: false,
      message: "Another vault operation is in progress.",
    });
    return;
  }
  if (
    typeof args?.path !== "string" ||
    !password ||
    password.length === 0 ||
    password.includes(0) ||
    !["auto", "primary", "hidden"].includes(args.mode || "auto")
  ) {
    deliver({
      action: "vault_mounted",
      success: false,
      message: "Enter a valid password and volume mode.",
    });
    return;
  }
  if (
    !listVaults().some((v) => v.path.toLowerCase() === args.path.toLowerCase())
  ) {
    deliver({
      action: "vault_mounted",
      success: false,
      message: "Select this container through Open existing vault first.",
    });
    return;
  }
  const command = secretCommand("mount_vault_v2|", [args.path, password, args.mode || "auto"]);
  state.pendingMount = true;
  if (!send(command, "vault_mounted")) state.pendingMount = false;
}
ipcMain.on("vault-dismount", (event) => {
  if (authorized(event) && !state.pendingCreate && !state.pendingMount)
    send("dismount_vault", "vault_dismounted");
});
ipcMain.on("vault-list", (event) => {
  if (!authorized(event)) return;
  event.reply(
    "backend-message",
    JSON.stringify({
      action: "vault_list",
      success: true,
      vaults: listVaults(),
    }),
  );
  if (state.online) send("status");
});
ipcMain.on("vault-open-drive", (event) => {
  if (authorized(event) && state.mounted.recoveryPending) {
    deliver({ action: "error", success: false, message: "The vault is paused after a storage error. Check its storage connection and retry Close in Vaults." });
    return;
  }
  if (authorized(event) && state.mounted.path)
    shell.openPath("V:\\").then((error) => {
      if (error) deliver({ action: "error", success: false, message: error });
    });
});
ipcMain.handle("vault-import", async (event) => {
  checkSender(event);
  const result = await dialog.showOpenDialog(getWindow(), {
    title: "Open existing vault",
    properties: ["openFile"],
    filters: [{ name: "Vault containers", extensions: ["vault"] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const item = library.add(result.filePaths[0], state.mounted);
  deliver({ action: "vault_list", success: true, vaults: listVaults() });
  return item;
});
ipcMain.handle("vault-delete", async (event, args) => {
  checkSender(event);
  if (state.pendingCreate || state.pendingMount || state.quitting)
    throw Error("Wait for the vault operation to finish.");
  state.pendingMount = true;
  try {
    await library.remove(args?.path, args?.name, state.mounted, args?.token);
    deliver({ action: "vault_list", success: true, vaults: listVaults() });
    return true;
  } finally {
    state.pendingMount = false;
  }
});
ipcMain.handle("storage-info", (event) => {
  checkSender(event);
  return {
    directory: vaultDirectory,
    synchronization:
      "This folder may be synchronized or backed up by other software. Check its provider settings.",
  };
});
function onVaultDrive(folder) {
  return (
    folder.slice(0, 2).toLowerCase() === "v:" ||
    path.parse(folder).root.replace(/[\\/]+$/, "").toLowerCase() === "v:"
  );
}
ipcMain.handle("vault-folder-change", async (event) => {
  checkSender(event);
  if (state.pendingCreate || state.pendingMount || state.quitting)
    throw Error("Wait for the vault operation to finish.");
  const result = await dialog.showOpenDialog(getWindow(), {
    title: "Choose the default vault folder",
    properties: ["openDirectory", "createDirectory"],
    defaultPath: vaultDirectory,
  });
  if (result.canceled || !result.filePaths.length) return null;
  if (state.pendingCreate || state.pendingMount || state.quitting)
    throw Error("Wait for the vault operation to finish.");
  const chosen = result.filePaths[0];
  if (typeof chosen !== "string" || !path.isAbsolute(chosen) || onVaultDrive(chosen))
    throw Error("Choose a folder on another drive. V: is used by the open vault.");
  let folder;
  try {
    folder = fs.realpathSync(chosen);
  } catch {
    throw Error(
      "The vault folder is unavailable: reconnect its drive or choose another in Settings > Storage.",
    );
  }
  if (onVaultDrive(folder))
    throw Error("Choose a folder on another drive. V: is used by the open vault.");
  let info;
  try {
    info = fs.statSync(folder);
  } catch {
    throw Error(
      "The vault folder is unavailable: reconnect its drive or choose another in Settings > Storage.",
    );
  }
  if (!info.isDirectory()) throw Error("Choose a folder, not a file.");
  const probe = path.join(folder, `.auracrypt-write-test-${randomUUID()}.tmp`);
  try {
    fs.closeSync(fs.openSync(probe, "wx"));
  } catch {
    throw Error(
      "AuraCrypt cannot write to that folder. Choose a folder you can save files in.",
    );
  } finally {
    try {
      fs.unlinkSync(probe);
    } catch {}
  }
  const nextSaved = uniqueFolders([folder, ...savedVaultFolders]);
  try {
    fs.mkdirSync(path.dirname(vaultFoldersPath), { recursive: true });
    writeFileAtomic(vaultFoldersPath, JSON.stringify(nextSaved));
  } catch {
    throw Error(
      "AuraCrypt could not save the new vault folder. Your current folder was kept.",
    );
  }
  savedVaultFolders = nextSaved;
  vaultDirectory = folder;
  const nextDirectories = uniqueFolders([folder, ...directories]);
  directories.length = 0;
  directories.push(...nextDirectories);
  deliver({ action: "vault_list", success: true, vaults: listVaults() });
  return folder;
});
module.exports = { listVaults, getVaultDirectory: () => vaultDirectory };
