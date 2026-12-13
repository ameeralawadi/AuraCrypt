const { ipcMain, shell, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const { randomUUID } = require("node:crypto");
const { runFileOperation } = require("../file-service.cjs");
const { keyWorker } = require("../key-service.cjs");
const { fromStat, matchesStat } = require("../file-identity.cjs");
const { getWindow, deliver, authorized, checkSender } = require("./window.cjs");
const { backendPath, state } = require("./backend.cjs");
const { listVaults, getVaultDirectory } = require("./vault-ipc.cjs");
const appDirectory = path.join(__dirname, "..");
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
    const appFolder = fs.realpathSync(appDirectory).toLowerCase() + path.sep;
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
  checkSender(event, "This window cannot select files.");
  const result = await dialog.showOpenDialog(getWindow(), {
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
  checkSender(event, "This window cannot select files.");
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
  checkSender(event, "This window cannot run file operations.");
  if (fileJob.running || preparingFileJob || state.keyBusy || state.quitting)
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
      const keyState = JSON.parse(await keyWorker(backendPath, ["state"]));
      if (!keyState.exists)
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
    if (!success)
      fileJob.message = "Some files could not be processed. Review the results below.";
    else if (warning)
      fileJob.message = "Output files were saved. Review the warnings in the results below.";
    else
      fileJob.message = `${chosen.length} ${chosen.length === 1 ? "file" : "files"} processed.${action !== "shredding" && !keepOriginals ? " Originals moved to the Recycle Bin." : ""}`;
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
ipcMain.handle("reveal-path", async (event, target) => {
  checkSender(event);
  const vaultDirectory = getVaultDirectory();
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
module.exports = { fileBusy: () => fileJob.running || preparingFileJob };
