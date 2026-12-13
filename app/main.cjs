const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Tray, nativeTheme, net } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { runFileOperation } = require("./file-service.cjs");
const { createVaultLibrary, writeFileAtomic } = require("./vault-library.cjs");
const { keyWorker, exportBackup, importBackup, checkPassword, checkNewBackupPassword } = require("./key-service.cjs");
const { randomUUID } = require("node:crypto");
const { fromStat, matchesStat } = require("./file-identity.cjs");
const { createAssistantClient } = require("./assistant-service.cjs");
const { createUpdater, hashFile, releaseNotesUrl, versionParts } = require("./update-service.cjs");
const assistantClient = createAssistantClient();
app.setPath("userData", path.join(app.getPath("appData"), "quick-start")); // existing installs keep their data in the folder named after the old package name
if (process.platform === "win32") app.setAppUserModelId("com.auracrypt.desktop");
// Installed builds ignore developer overrides: a user-level environment variable must not swap the engine that receives vault passwords.
if (app.isPackaged) for (const name of Object.keys(process.env)) if (name.toUpperCase().startsWith("AURACRYPT_")) delete process.env[name]; // Windows ignores case in these names
let keyBusy = false;
const backendPath = app.isPackaged
  ? path.join(process.resourcesPath, "USB_Encryptor.exe")
  : process.env.AURACRYPT_BACKEND ||
    path.join(__dirname, "..", "engine", "build-vault", "Release", "USB_Encryptor.exe");
const selectedFiles = new Map();
const permittedOutputs = new Set();
let fileJob = {
  running: false,
  action: "",
  current: 0,
  total: 0,
  message: "",
  results: [],
};
let preparingFileJob = false;
let mainWindow, cppBackend, tray, trayMenu;
let online = false;
let everReady = false; // offline() can also mean "lost contact with a running engine", which may still have a vault open
let shutdownTimer = null;
let mounted = {
  path: "",
  mode: "",
  readOnly: false,
  sizeBytes: 0,
  usedBytes: 0,
  fileCount: 0,
};
let pendingCreate = "",
  pendingMount = false,
  quitting = false,
  allowQuit = false;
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
function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
function deliver(message) {
  // A refused exit or failed lock must be seen, even when AuraCrypt is only in the tray.
  if (message.success === false && ["error", "vault_dismounted", "vault_shutdown"].includes(message.action) &&
      mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) showWindow();
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send("backend-message", JSON.stringify(message));
}
function authorized(event) {
  return mainWindow && event.sender === mainWindow.webContents;
}
// Passwords arrive from the page as bytes, never strings, so every copy this process holds can be zeroed.
function secretBytes(value) {
  return value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.length) : null;
}
// Counts characters, not bytes. Text that isn't valid UTF-8 counts as 0, so it is refused.
function characterCount(bytes) {
  try {
    return [...new TextDecoder("utf-8", { fatal: true }).decode(bytes)].length;
  } catch {
    return 0;
  }
}
function wipe(...values) {
  for (const value of values) if (value instanceof Uint8Array) value.fill(0);
}
// Percent-encodes bytes exactly as encodeURIComponent encodes the same UTF-8 text, so the engine protocol is unchanged.
const UNRESERVED = new Set(Buffer.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"));
const UPPER_HEX = Buffer.from("0123456789ABCDEF");
function percentBytes(bytes) {
  const out = Buffer.alloc(bytes.length * 3);
  let n = 0;
  for (const b of bytes) {
    if (UNRESERVED.has(b)) out[n++] = b;
    else { out[n++] = 37; out[n++] = UPPER_HEX[b >> 4]; out[n++] = UPPER_HEX[b & 15]; }
  }
  return out.subarray(0, n);
}
// Builds a command line from text fields and secret byte fields; send() zeroes it.
function secretCommand(prefix, fields) {
  const parts = fields.map((field) => (field instanceof Uint8Array ? percentBytes(field) : Buffer.from(encodeURIComponent(String(field)))));
  const command = Buffer.concat([Buffer.from(prefix), ...parts.flatMap((part, i) => (i ? [Buffer.from("|"), part] : [part]))]);
  wipe(...parts);
  return command;
}
function send(command, failureAction = "error") {
  if (quitting && !["prepare_shutdown", "prepare_shutdown|if_unused", "status"].includes(command)) {
    deliver({ action: failureAction, success: false, message: "AuraCrypt is closing the vault. Wait for the result before starting another action." });
    wipe(command);
    return false;
  }
  if (!online || !cppBackend || !cppBackend.stdin.writable) {
    deliver({
      action: failureAction,
      success: false,
      message:
        "The vault engine is unavailable. Restart AuraCrypt or check the setup guide in Settings.",
    });
    wipe(command);
    return false;
  }
  if (Buffer.isBuffer(command)) {
    const line = Buffer.concat([command, Buffer.from("\n")]);
    wipe(command);
    cppBackend.stdin.write(line, () => line.fill(0)); // zeroed only once it has been written
  } else cppBackend.stdin.write(command + "\n");
  return true;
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
  return library.list(mounted);
}
function backendMessage(message) {
  if (message.status === "ready") online = everReady = true;
  if (typeof message.mountedPath === "string") {
    mounted = {
      path: message.mountedPath,
      mode: message.mountedMode || "",
      readOnly: !!message.readOnly,
      recoveryPending: !!message.recoveryPending,
      sizeBytes: message.volumeSizeBytes || 0,
      usedBytes: message.usedBytes || 0,
      fileCount: message.fileCount || 0,
    };
  }
  if (message.action === "vault_created") {
    if (message.success) message.path = pendingCreate;
    pendingCreate = "";
  }
  if (message.action === "vault_mounted") pendingMount = false;
  if (["status", "vault_shutdown", "vault_dismounted", "vault_mounted"].includes(message.action))
    deliver({ action: "vault_list", success: true, vaults: listVaults() });
  if (message.action === "vault_shutdown" && quitting) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
    if (message.success && cppBackend) {
      cppBackend.once("close", () => { allowQuit = true; app.quit(); });
      // Do not signal EOF until the native host has acknowledged durable close.
      cppBackend.stdin.end("exit\n");
    } else {
      quitting = false;
      updateExitRefused(message.message);
    }
  }
  deliver(message);
}
const appVersion = app.getVersion?.() || "0.2.0";
// Written just before the installer starts; the next start reads it once to report whether the update worked.
const updateMarker = path.join(app.getPath("userData"), "update-pending.json");
function takeUpdateMarker() {
  try {
    const { version } = JSON.parse(fs.readFileSync(updateMarker, "utf8"));
    fs.unlinkSync(updateMarker);
    return versionParts(version) ? version : "";
  } catch {
    return "";
  }
}
let updateToInstall = null; // set while AuraCrypt is closing to install a verified update
const updater = createUpdater({
  version: appVersion,
  finished: takeUpdateMarker(),
  fetch: (...args) => net.fetch(...args),
  isBusy: () => fileJob.running || preparingFileJob || keyBusy || !!pendingCreate || pendingMount || quitting,
  openVault: () => mounted.path ? { path: mounted.path, name: path.basename(mounted.path, ".vault") } : null,
  install(update) {
    updateToInstall = update;
    app.quit(); // the normal exit: the vault is flushed and closed first, or the exit is refused
  },
  onState(update) {
    if (["confirm", "failed"].includes(update.status)) showWindow(); // may have finished while AuraCrypt was in the tray
    deliver({ action: "update_state", update });
  },
});
function updateExitRefused(reason = "Check its storage connection, then try again.") {
  if (!updateToInstall) return;
  updateToInstall = null;
  const name = mounted.path && path.basename(mounted.path, ".vault");
  updater.fail(name ? `Couldn’t lock ${name}. ${reason}` : "AuraCrypt couldn’t close safely. Try again.");
}
// Setup waits for AuraCrypt to close, installs (Windows asks for permission) and opens it again, updated or not.
async function startInstaller({ file, version, sha512 }) {
  const reopen = () => { app.relaunch(); app.exit(0); };
  try { fs.writeFileSync(updateMarker, JSON.stringify({ version })); } catch { /* only the result message is lost */ }
  // Closing the vault takes seconds and other programs can write to the file's folder, so it is checked again right before it runs.
  // shortcut: a swap in the instant between this check and the start is still possible; run setup from an admin-only folder to close it.
  if (await hashFile(file).catch(() => "") !== sha512) return reopen();
  const setup = spawn(file, ["/passive", "/norestart", "-update"], { detached: true, stdio: "ignore" });
  setup.once("error", reopen);
  setup.once("spawn", () => { setup.unref(); app.exit(0); });
}
function offline(message) {
  online = false;
  mounted = {
    path: "",
    mode: "",
    readOnly: false,
    sizeBytes: 0,
    usedBytes: 0,
    fileCount: 0,
  };
  if (pendingCreate) {
    deliver({ action: "vault_created", success: false, message });
    pendingCreate = "";
  }
  if (pendingMount) {
    deliver({ action: "vault_mounted", success: false, message });
    pendingMount = false;
  }
  deliver({ action: "backend_status", success: false, message });
}
// Older versions staged plaintext copies in %TEMP%, and a crash could leave them there. File jobs no longer
// use %TEMP%; this removes such leftovers. Jobs never run at startup (single instance),
// and the age check keeps anything another process is still using.
function removeStaleStaging() {
  const root = require("os").tmpdir(), cutoff = Date.now() - 60 * 60 * 1000;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return; }
  for (const name of names) {
    if (!/^auracrypt-(job|key|update)-/.test(name)) continue;
    const folder = path.join(root, name);
    try {
      const stat = fs.lstatSync(folder);
      if (stat.isDirectory() && !stat.isSymbolicLink() && stat.mtimeMs < cutoff) fs.rmSync(folder, { recursive: true, force: true });
    } catch { /* a locked leftover is retried next start */ }
  }
}
function createWindow() {
  removeStaleStaging();
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 940,
    resizable: true,
    minWidth: 1000,
    minHeight: 700,
    frame: false,
    icon: path.join(__dirname, "public", "auracrypt-windows.ico"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged, // installed builds: no DevTools to inspect paths or memory
      spellcheck: false, // it can download dictionaries, and AuraCrypt goes online only for updates
      preload: path.join(__dirname, "preload.cjs"),
    },
    autoHideMenuBar: true,
    backgroundColor: "#111213",
  });
  mainWindow.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
  // An offline encryption tool needs no camera, microphone, notifications or other browser permissions.
  // Only writing plain text to the clipboard (the Copy buttons) is allowed, and only for this window.
  mainWindow.webContents.session?.setPermissionRequestHandler?.((webContents, permission, callback) =>
    callback(permission === "clipboard-sanitized-write" && webContents === mainWindow.webContents));
  mainWindow.webContents.on?.("will-navigate", (event) =>
    event.preventDefault(),
  );
  mainWindow.loadFile(path.join(__dirname, "dist", "index.html"));
  mainWindow.on("close", (event) => {
    if (!allowQuit) {
      event.preventDefault();
      mainWindow.hide(); // the app, and any open vault, keep running in the tray
    }
  });
  tray = new Tray(path.join(__dirname, "public", "auracrypt-windows.ico"));
  tray.setToolTip("AuraCrypt");
  tray.on("click", showWindow);
  tray.on("right-click", openTrayMenu);
  // Windows shutdown or sign-out: hold it while an open vault is flushed and closed through the normal quit path.
  mainWindow.on("query-session-end", (event) => {
    if (!mounted.path) return;
    event.preventDefault();
    app.quit();
  });
  // Only use the repaired engine, never silently fall back to an older incompatible build.
  if (!fs.existsSync(backendPath)) {
    offline(
      "The vault engine is missing. Check the setup guide or restore the application files.",
    );
    return;
  }
  cppBackend = spawn(backendPath, ["--vault-only"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  cppBackend.stdout.setEncoding("utf8");
  cppBackend.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // one unreadable line must not hide a still-mounted vault
      }
      backendMessage(message);
    }
  });
  cppBackend.stderr.on("data", () => {
    /* Never forward or persist commands/passwords. */
  });
  cppBackend.stdin.on("error", () =>
    offline("Lost the connection to the vault engine."),
  );
  cppBackend.on("error", () =>
    offline(
      "Could not start the vault engine. Restart AuraCrypt or check the setup guide in Settings.",
    ),
  );
  cppBackend.on("close", (code) => {
    if (shutdownTimer) updateExitRefused(); // it stopped without confirming that the vault was saved
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
    cppBackend = null;
    offline(`Vault engine closed (code ${code}).`);
  });
}
function canLock() {
  return !!mounted.path && !pendingCreate && !pendingMount && !quitting;
}
function openPage(page) {
  showWindow();
  deliver({ action: "open_page", page });
}
// Must be a native menu: Windows closes the hidden-icons panel under any other kind of window.
async function openTrayMenu() {
  let theme;
  try { theme = JSON.parse(await mainWindow.webContents.executeJavaScript('localStorage.getItem("auracrypt_settings")'))?.theme; } catch { /* keep dark, the app default */ }
  nativeTheme.themeSource = theme === "light" || theme === "system" ? theme : "dark";
  const colour = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const item = (name, label, click, enabled = true) => ({ label, click, enabled,
    icon: path.join(__dirname, "dist", "tray", `${name}-${colour}@2x.png`) });
  trayMenu = Menu.buildFromTemplate([
    item("open", "Open AuraCrypt", () => openPage("dashboard")),
    item("lock", "Lock vault", () => { if (canLock()) send("dismount_vault", "vault_dismounted"); }, canLock()),
    item("settings", "Settings", () => openPage("settings")),
    { type: "separator" },
    item("exit", "Exit", () => app.quit()),
  ]);
  // The window follows Windows by itself when its theme is System, so the override ends with the menu.
  trayMenu.once("menu-will-close", () => { nativeTheme.themeSource = "system"; });
  tray.popUpContextMenu(trayMenu);
}
app.disableHardwareAcceleration();
// Electron's default menu adds DevTools and reload shortcuts (Ctrl+Shift+I, Ctrl+R) even with the menu bar hidden.
if (app.isPackaged) Menu.setApplicationMenu(null);
if (!app.requestSingleInstanceLock()) {
  app.exit(0); // a second copy would start a second engine competing for V:
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(createWindow);
}
app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  assistantClient.cancel();
  if (fileJob.running || preparingFileJob || keyBusy || pendingCreate || pendingMount) {
    event.preventDefault();
    deliver({
      action: "error",
      success: false,
      message:
        "Wait for the current file operation to finish before exiting AuraCrypt.",
    });
    return;
  }
  if (allowQuit || !cppBackend || !everReady) {
    // No engine, or one that never became ready: nothing can be mounted, so close without waiting for it.
    allowQuit = true;
    cppBackend?.kill();
    return;
  }
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  shutdownTimer = setTimeout(() => {
    quitting = false;
    shutdownTimer = null;
    updateExitRefused();
    deliver({ action: "error", success: false,
      message: "The vault has not confirmed a safe close. AuraCrypt kept the engine running. Check the storage connection, then choose Exit again." });
  }, 15000);
  // An update never closes a vault while a program has one of its files open; Exit saves what was written and closes it.
  if (!send(updateToInstall ? "prepare_shutdown|if_unused" : "prepare_shutdown", "vault_shutdown")) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
    quitting = false;
    updateExitRefused();
  }
});
app.on("will-quit", (event) => {
  if (!updateToInstall) return;
  event.preventDefault(); // stay just long enough to see that setup started
  const update = updateToInstall;
  updateToInstall = null;
  startInstaller(update);
});
ipcMain.handle("vault-state", (event) =>
  authorized(event) ? { online, vaultDirectory, mounted } : null,
);
ipcMain.on("send-to-backend", (event, command) => {
  if (authorized(event) && command === "status") send("status");
});
ipcMain.on("vault-create", (event, args) => {
  const primary = secretBytes(args?.primaryPassword), hidden = secretBytes(args?.hiddenPassword);
  try {
    if (!authorized(event)) return;
    if (pendingCreate || pendingMount || quitting)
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
    pendingCreate = fullPath;
    if (!send(command, "vault_created")) pendingCreate = "";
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
  if (pendingMount || pendingCreate || quitting) {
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
  pendingMount = true;
  if (!send(command, "vault_mounted")) pendingMount = false;
}
ipcMain.on("vault-dismount", (event) => {
  if (authorized(event) && !pendingCreate && !pendingMount)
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
  if (online) send("status");
});
ipcMain.on("vault-open-drive", (event) => {
  if (authorized(event) && mounted.recoveryPending) {
    deliver({ action: "error", success: false, message: "The vault is paused after a storage error. Check its storage connection and retry Close in Vaults." });
    return;
  }
  if (authorized(event) && mounted.path)
    shell.openPath("V:\\").then((error) => {
      if (error) deliver({ action: "error", success: false, message: error });
    });
});
ipcMain.on("window-minimize", (event) => {
  if (authorized(event)) mainWindow.minimize();
});
ipcMain.on("window-maximize", (event) => {
  if (authorized(event))
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.on("window-close", (event) => {
  if (authorized(event)) mainWindow.close();
});

async function rememberFiles(paths) {
  if (!Array.isArray(paths) || paths.length > 1000)
    throw new Error("Select up to 1,000 files at a time.");
  const result = [];
  for (const candidate of paths) {
    if (typeof candidate !== "string" || !path.isAbsolute(candidate))
      throw new Error("Select a file using Add files or drag and drop.");
    const original = await fs.promises.lstat(candidate, { bigint: true });
    if (!original.isFile() || original.isSymbolicLink() || original.nlink !== 1n)
      throw new Error(
        "Select regular files. Folders and linked files are not supported.",
      );
    const fullPath = await fs.promises.realpath(candidate);
    const lower = fullPath.toLowerCase();
    const appFolder = fs.realpathSync(__dirname).toLowerCase() + path.sep;
    if (
      lower.startsWith(appFolder) ||
      /(?:^|[\\/])(windows|program files(?: \(x86\))?|programdata|appdata|boot|system volume information|recovery)(?:[\\/]|$)/i.test(
        fullPath,
      ) ||
      /\.(vault|key)$/i.test(fullPath)
    )
      throw new Error(
        "Choose personal files outside application and system folders. Vault containers and key files are protected.",
      );
    const file = {
      path: fullPath,
      name: path.basename(fullPath),
      size: Number(original.size),
      selectionToken: matchesStat(selectedFiles.get(lower)?.identity, original)
        ? selectedFiles.get(lower).selectionToken : randomUUID(),
    };
    selectedFiles.set(lower, {
      ...file,
      identity: fromStat(original),
    });
    result.push(file);
  }
  return result;
}
ipcMain.handle("files-pick", async (event, args) => {
  if (!authorized(event)) throw new Error("This window cannot select files.");
  const result = await dialog.showOpenDialog(mainWindow, {
    title:
      args?.mode === "shredding" ? "Choose files to shred" : "Choose files",
    properties: ["openFile", "multiSelections"],
    ...(args?.mode === "decrypt"
      ? {
          filters: [
            { name: "AuraCrypt files", extensions: ["AuraCrypt"] },
          ],
        }
      : {}),
  });
  return result.canceled ? [] : rememberFiles(result.filePaths);
});
// Paths from a real drag and drop, reported by the preload itself (the page cannot send on this channel).
let droppedPaths = new Set();
ipcMain.on("files-dropped", (event, paths) => {
  if (!authorized(event) || !Array.isArray(paths)) return;
  droppedPaths = new Set(paths.filter((item) => typeof item === "string").map((item) => item.toLowerCase()));
});
ipcMain.handle("files-add", (event, paths) => {
  if (!authorized(event)) throw new Error("This window cannot select files.");
  // Only files the user actually dropped: a compromised page must not queue arbitrary paths (for example for shredding).
  if (!Array.isArray(paths) || paths.some((item) => typeof item !== "string" || !droppedPaths.has(item.toLowerCase())))
    throw new Error("Select a file using Add files or drag and drop.");
  droppedPaths = new Set();
  return rememberFiles(paths);
});
ipcMain.handle("file-job-state", (event) =>
  authorized(event) ? fileJob : null,
);
ipcMain.handle("files-run", async (event, args) => {
  if (!authorized(event))
    throw new Error("This window cannot run file operations.");
  if (fileJob.running || preparingFileJob || keyBusy || quitting)
    throw new Error("Another file operation is already running.");
  if (
    !["encrypt", "decrypt", "shredding"].includes(args?.action) ||
    !Array.isArray(args.paths) ||
    !args.paths.length ||
    args.paths.length > 1000
  )
    throw new Error("Choose files and an operation first.");
  if (
    args.action === "shredding" &&
    (args.confirmed !== true || ![3, 7].includes(args.passes))
  )
    throw new Error("Confirm shredding and choose 3 or 7 passes.");
  if (typeof args.pin !== "string" || !/^\d{0,8}$/.test(args.pin))
    throw new Error("Use a numeric PIN of up to 8 digits, or leave it blank.");
  if (args.keepOriginals !== undefined && typeof args.keepOriginals !== "boolean")
    throw new Error("Choose whether to keep original files.");
  const keepOriginals = args.keepOriginals !== false;
  const chosen = [];
  preparingFileJob = true;
  try {
    for (const [index, candidate] of args.paths.entries()) {
      if (typeof candidate !== "string")
        throw new Error("Select the files again.");
      const remembered = selectedFiles.get(candidate.toLowerCase());
      if (!remembered)
        throw new Error("Select the files again using Add files.");
      if ((args.action === "shredding" || !keepOriginals) &&
        (!Array.isArray(args.selectionTokens) ||
         args.selectionTokens.length !== args.paths.length ||
         args.selectionTokens[index] !== remembered.selectionToken))
        throw new Error("A selected file changed. Remove it from the list and add it again.");
      const current = await fs.promises.lstat(candidate, { bigint: true });
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.nlink !== 1n ||
        !matchesStat(remembered.identity, current)
      )
        throw new Error(
          "A selected file changed. Remove it from the list and add it again.",
        );
      if (!chosen.some((file) => file.path.toLowerCase() === remembered.path.toLowerCase()))
        chosen.push(remembered);
    }
  } catch (error) {
    preparingFileJob = false;
    throw error;
  }
  if (args.action !== "shredding") {
    try {
      const state = JSON.parse(await keyWorker(backendPath, ["state"]));
      if (!state.exists)
        throw new Error(
          "Create or restore your file key in Settings > Security before processing files.",
        );
    } catch (error) {
      preparingFileJob = false;
      throw error;
    }
  }
  const action = args.action,
    pin = args.pin,
    passes = args.passes;
  fileJob = {
    running: true,
    action,
    current: 0,
    total: chosen.length,
    keepOriginals,
    message: "Preparing your files...",
    results: [],
  };
  preparingFileJob = false;
  deliver({ action: "file_job_progress", job: fileJob });
  (async () => {
    for (const file of chosen) {
      fileJob.message = `Processing ${file.name}`;
      deliver({ action: "file_job_progress", job: fileJob });
      try {
        const result = await runFileOperation({
          backendPath,
          action,
          path: file.path,
          passes,
          pin,
          approvedIdentity: file.identity,
          keepOriginals,
          recycleOriginal: (source) => shell.trashItem(source),
        });
        if (result.output) permittedOutputs.add(result.output);
        fileJob.results.push({
          path: file.path,
          success: true,
          message: result.message,
          output: result.output,
          originalDisposition: result.originalDisposition,
          warning: result.warning,
        });
        if ((action === "shredding" || result.originalDisposition === "recycled") &&
            selectedFiles.get(file.path.toLowerCase())?.selectionToken === file.selectionToken)
          selectedFiles.delete(file.path.toLowerCase());
      } catch (error) {
        fileJob.results.push({
          path: file.path,
          success: false,
          message: error.message,
        });
      }
      fileJob.current++;
      deliver({ action: "file_job_progress", job: fileJob });
    }
    fileJob.running = false;
    const success = fileJob.results.every((result) => result.success);
    const warning = fileJob.results.some((result) => result.warning);
    fileJob.message = success
      ? warning
        ? "Output files were saved. Review the warnings in the results below."
        : `${chosen.length} ${chosen.length === 1 ? "file" : "files"} processed.${action !== "shredding" && !keepOriginals ? " Originals moved to the Recycle Bin." : ""}`
      : "Some files could not be processed. Review the results below.";
    deliver({
      action: "file_job_done",
      success,
      warning,
      job: fileJob,
      message: fileJob.message,
    });
  })();
  return { started: true };
});

function checkSender(event) {
  if (!authorized(event))
    throw Error("This window cannot perform that action.");
}
function checkAssistantSender(event) {
  if (!authorized(event) || !event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw Error("Only the main AuraCrypt window can use the assistant.");
}
ipcMain.handle("assistant-status", (event) => {
  checkAssistantSender(event);
  return assistantClient.status();
});
ipcMain.handle("assistant-ask", (event, payload) => {
  checkAssistantSender(event);
  if (quitting) throw Error("AuraCrypt is closing. Try the assistant after reopening it.");
  return assistantClient.ask(payload);
});
ipcMain.handle("assistant-cancel", (event) => {
  checkAssistantSender(event);
  return assistantClient.cancel();
});
ipcMain.handle("vault-import", async (event) => {
  checkSender(event);
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Open existing vault",
    properties: ["openFile"],
    filters: [{ name: "Vault containers", extensions: ["vault"] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const item = library.add(result.filePaths[0], mounted);
  deliver({ action: "vault_list", success: true, vaults: listVaults() });
  return item;
});
ipcMain.handle("vault-delete", async (event, args) => {
  checkSender(event);
  if (pendingCreate || pendingMount || quitting)
    throw Error("Wait for the vault operation to finish.");
  pendingMount = true;
  try {
    await library.remove(args?.path, args?.name, mounted, args?.token);
    deliver({ action: "vault_list", success: true, vaults: listVaults() });
    return true;
  } finally {
    pendingMount = false;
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
  if (pendingCreate || pendingMount || quitting)
    throw Error("Wait for the vault operation to finish.");
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose the default vault folder",
    properties: ["openDirectory", "createDirectory"],
    defaultPath: vaultDirectory,
  });
  if (result.canceled || !result.filePaths.length) return null;
  if (pendingCreate || pendingMount || quitting)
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
ipcMain.handle("reveal-path", async (event, target) => {
  checkSender(event);
  const allowed = [
    vaultDirectory,
    ...listVaults().map((v) => v.path),
    ...selectedFiles.values(),
  ].map((value) => (typeof value === "string" ? value : value.path));
  for (const output of permittedOutputs) allowed.push(output);
  if (
    typeof target !== "string" ||
    !allowed.some((value) => value.toLowerCase() === target.toLowerCase())
  )
    throw Error("Choose a listed file or folder.");
  if (target.toLowerCase() === vaultDirectory.toLowerCase()) {
    try {
      if (!fs.existsSync(vaultDirectory))
        fs.mkdirSync(vaultDirectory, { recursive: true });
    } catch {
      throw Error(
        "The vault folder is unavailable: reconnect its drive or choose another in Settings > Storage.",
      );
    }
    const error = await shell.openPath(vaultDirectory);
    if (error) throw Error(error);
  } else {
    if (!fs.existsSync(target))
      throw Error("This file has moved or is no longer available.");
    shell.showItemInFolder(target);
  }
  return true;
});
ipcMain.handle("app-info", (event) => {
  checkSender(event);
  return {
    appVersion,
    backendVersion: "0.2.0",
    electron: process.versions.electron || "",
    vaultFormat: 2,
  };
});
ipcMain.handle("update-state", (event) => {
  checkSender(event);
  return updater.state();
});
for (const action of ["check", "start", "confirm", "cancel"])
  ipcMain.handle(`update-${action}`, (event) => {
    checkSender(event);
    void updater[action](); // progress and results arrive as update_state messages
  });
ipcMain.handle("update-notes", (event) => {
  checkSender(event);
  return shell.openExternal(releaseNotesUrl(updater.state().version || appVersion));
});
ipcMain.handle("open-help", async (event) => {
  checkSender(event);
  const error = await shell.openPath(path.join(app.isPackaged ? process.resourcesPath : __dirname, "docs", "help.html"));
  if (error) throw Error(error);
  return true;
});
ipcMain.handle("key-state", async (event) => {
  checkSender(event);
  return JSON.parse(await keyWorker(backendPath, ["state"]));
});
async function keyAction(event, work, secret = null) {
  try {
    checkSender(event);
    if (keyBusy || fileJob.running || preparingFileJob || quitting)
      throw Error("Wait for the current file or key operation to finish.");
    keyBusy = true;
    try {
      return await work();
    } finally {
      keyBusy = false;
    }
  } finally {
    wipe(secret); // also when the request is refused before work() runs
  }
}
function keyPin(args) {
  if (typeof args?.pin !== "string" || !/^\d{0,8}$/.test(args.pin))
    throw Error("Use the original numeric desktop PIN, or leave it blank.");
  return args.pin;
}
ipcMain.handle("key-create", (event, args) =>
  keyAction(event, async () => {
    await keyWorker(backendPath, ["create"], keyPin(args));
    return true;
  }),
);
ipcMain.handle("key-verify", (event, args) =>
  keyAction(event, async () => {
    await keyWorker(backendPath, ["verify"], keyPin(args));
    return true;
  }),
);
ipcMain.handle("key-export", (event, args) => {
  const password = secretBytes(args?.password);
  return keyAction(event, async () => {
    const pin = keyPin(args);
    checkNewBackupPassword(password);
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "Save encrypted file-key backup",
      defaultPath: "AuraCrypt-file-key.acbackup",
      filters: [{ name: "AuraCrypt key backup", extensions: ["acbackup"] }],
    });
    if (choice.canceled || !choice.filePath) return null;
    await exportBackup({
      backendPath,
      destination: choice.filePath,
      password,
      pin,
    });
    return { path: choice.filePath };
  }, password);
});
ipcMain.handle("key-import", (event, args) => {
  const password = secretBytes(args?.password);
  return keyAction(event, async () => {
    const pin = keyPin(args);
    checkPassword(password);
    if (args?.confirmed !== true)
      throw Error(
        "Confirm that you have backed up any current file key before restoring another.",
      );
    const choice = await dialog.showOpenDialog(mainWindow, {
      title: "Restore encrypted file-key backup",
      properties: ["openFile"],
      filters: [{ name: "AuraCrypt key backup", extensions: ["acbackup"] }],
    });
    if (choice.canceled || !choice.filePaths.length) return null;
    await importBackup({
      backendPath,
      source: choice.filePaths[0],
      password,
      pin,
    });
    return true;
  }, password);
});
