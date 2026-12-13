const { app, ipcMain, shell, Menu, net } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { createAssistantClient } = require("./assistant-service.cjs");
const { createUpdater, hashFile, releaseNotesUrl, versionParts } = require("./update-service.cjs");
const assistantClient = createAssistantClient();
// Existing installs keep their data in the folder named after the old package name; Electron derives its default from the current one. Only Electron's default is replaced: a test harness may already have chosen a profile.
if (app.getPath("userData") === path.join(app.getPath("appData"), app.getName())) app.setPath("userData", path.join(app.getPath("appData"), "quick-start"));
if (process.platform === "win32") app.setAppUserModelId("com.auracrypt.desktop");
// Installed builds ignore developer overrides: a user-level environment variable must not swap the engine that receives vault passwords.
if (app.isPackaged) for (const name of Object.keys(process.env)) if (name.toUpperCase().startsWith("AURACRYPT_")) delete process.env[name]; // Windows ignores case in these names
// Required only now: these modules read userData and AURACRYPT_* settings when they load.
const { getWindow, showWindow, deliver, authorized, checkSender, createWindow } = require("./main/window.cjs");
const backend = require("./main/backend.cjs");
const { state, send, startBackend } = backend;
const { listVaults } = require("./main/vault-ipc.cjs");
const { fileBusy } = require("./main/file-ipc.cjs");
require("./main/key-ipc.cjs");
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
  isBusy: () => fileBusy() || state.keyBusy || !!state.pendingCreate || state.pendingMount || state.quitting,
  openVault: () => state.mounted.path ? { path: state.mounted.path, name: path.basename(state.mounted.path, ".vault") } : null,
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
  const name = state.mounted.path && path.basename(state.mounted.path, ".vault");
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
app.disableHardwareAcceleration();
// Electron's default menu adds DevTools and reload shortcuts (Ctrl+Shift+I, Ctrl+R) even with the menu bar hidden.
if (app.isPackaged) Menu.setApplicationMenu(null);
if (!app.requestSingleInstanceLock()) {
  app.exit(0); // a second copy would start a second engine competing for V:
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(() => {
    removeStaleStaging();
    createWindow(backend);
    startBackend({ listVaults, updateExitRefused });
  });
}
app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  assistantClient.cancel();
  if (fileBusy() || state.keyBusy || state.pendingCreate || state.pendingMount) {
    event.preventDefault();
    deliver({
      action: "error",
      success: false,
      message:
        "Wait for the current file operation to finish before exiting AuraCrypt.",
    });
    return;
  }
  if (state.allowQuit || !state.cppBackend || !state.everReady) {
    // No engine, or one that never became ready: nothing can be mounted, so close without waiting for it.
    state.allowQuit = true;
    state.cppBackend?.kill();
    return;
  }
  event.preventDefault();
  if (state.quitting) return;
  state.quitting = true;
  state.shutdownTimer = setTimeout(() => {
    state.quitting = false;
    state.shutdownTimer = null;
    updateExitRefused();
    deliver({ action: "error", success: false,
      message: "The vault has not confirmed a safe close. AuraCrypt kept the engine running. Check the storage connection, then choose Exit again." });
  }, 15000);
  // An update never closes a vault while a program has one of its files open; Exit saves what was written and closes it.
  if (!send(updateToInstall ? "prepare_shutdown|if_unused" : "prepare_shutdown", "vault_shutdown")) {
    clearTimeout(state.shutdownTimer);
    state.shutdownTimer = null;
    state.quitting = false;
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
function checkAssistantSender(event) {
  if (!authorized(event) || !event.senderFrame || event.senderFrame !== getWindow().webContents.mainFrame)
    throw Error("Only the main AuraCrypt window can use the assistant.");
}
ipcMain.handle("assistant-status", (event) => {
  checkAssistantSender(event);
  return assistantClient.status();
});
ipcMain.handle("assistant-ask", (event, payload) => {
  checkAssistantSender(event);
  if (state.quitting) throw Error("AuraCrypt is closing. Try the assistant after reopening it.");
  return assistantClient.ask(payload);
});
ipcMain.handle("assistant-cancel", (event) => {
  checkAssistantSender(event);
  return assistantClient.cancel();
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
