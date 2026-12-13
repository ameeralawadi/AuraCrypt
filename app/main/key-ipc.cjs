const { ipcMain, dialog } = require("electron");
const { keyWorker, exportBackup, importBackup, checkPassword, checkNewBackupPassword } = require("../key-service.cjs");
const { getWindow, checkSender } = require("./window.cjs");
const { backendPath, state, secretBytes, wipe } = require("./backend.cjs");
const { fileBusy } = require("./file-ipc.cjs");
ipcMain.handle("key-state", async (event) => {
  checkSender(event);
  return JSON.parse(await keyWorker(backendPath, ["state"]));
});
async function keyAction(event, work, secret = null) {
  try {
    checkSender(event);
    if (state.keyBusy || fileBusy() || state.quitting)
      throw Error("Wait for the current file or key operation to finish.");
    state.keyBusy = true;
    try {
      return await work();
    } finally {
      state.keyBusy = false;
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
    const choice = await dialog.showSaveDialog(getWindow(), {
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
    const choice = await dialog.showOpenDialog(getWindow(), {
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
