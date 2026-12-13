const { app, BrowserWindow, ipcMain, Menu, Tray, nativeTheme } = require("electron");
const path = require("path");
const appDirectory = path.join(__dirname, "..");
let mainWindow, tray, trayMenu;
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
function checkSender(event, message = "This window cannot perform that action.") {
  if (!authorized(event)) throw Error(message);
}
function createWindow({ state, send, canLock }) {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 940,
    resizable: true,
    minWidth: 1000,
    minHeight: 700,
    frame: false,
    icon: path.join(appDirectory, "public", "auracrypt-windows.ico"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged, // installed builds: no DevTools to inspect paths or memory
      spellcheck: false, // it can download dictionaries, and AuraCrypt goes online only for updates
      preload: path.join(appDirectory, "preload.cjs"),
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
  mainWindow.loadFile(path.join(appDirectory, "dist", "index.html"));
  mainWindow.on("close", (event) => {
    if (!state.allowQuit) {
      event.preventDefault();
      mainWindow.hide(); // the app, and any open vault, keep running in the tray
    }
  });
  tray = new Tray(path.join(appDirectory, "public", "auracrypt-windows.ico"));
  tray.setToolTip("AuraCrypt");
  tray.on("click", showWindow);
  tray.on("right-click", () => openTrayMenu(canLock, send));
  // Windows shutdown or sign-out: hold it while an open vault is flushed and closed through the normal quit path.
  mainWindow.on("query-session-end", (event) => {
    if (!state.mounted.path) return;
    event.preventDefault();
    app.quit();
  });
}
function openPage(page) {
  showWindow();
  deliver({ action: "open_page", page });
}
// Must be a native menu: Windows closes the hidden-icons panel under any other kind of window.
async function openTrayMenu(canLock, send) {
  let theme;
  try { theme = JSON.parse(await mainWindow.webContents.executeJavaScript('localStorage.getItem("auracrypt_settings")'))?.theme; } catch { /* keep dark, the app default */ }
  nativeTheme.themeSource = theme === "light" || theme === "system" ? theme : "dark";
  const colour = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const item = (name, label, click, enabled = true) => ({ label, click, enabled,
    icon: path.join(appDirectory, "dist", "tray", `${name}-${colour}@2x.png`) });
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
module.exports = { getWindow: () => mainWindow, showWindow, deliver, authorized, checkSender, createWindow };
