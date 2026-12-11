const { contextBridge, ipcRenderer, webUtils } = require("electron");
const sends = new Set([
  "vault-create",
  "vault-mount",
  "vault-dismount",
  "vault-list",
  "vault-open-drive",
  "window-minimize",
  "window-maximize",
  "window-close",
]);
const requests = new Set([
  "vault-state",
  "file-job-state",
  "files-pick",
  "files-add",
  "files-run",
  "vault-import",
  "vault-delete",
  "storage-info",
  "vault-folder-change",
  "reveal-path",
  "key-state",
  "key-create",
  "key-verify",
  "key-export",
  "key-import",
  "app-info",
  "open-help",
  "update-state",
  "update-check",
  "update-start",
  "update-confirm",
  "update-cancel",
  "update-notes",
  "assistant-status",
  "assistant-ask",
  "assistant-cancel",
]);
let dropped = [];
window.addEventListener(
  "drop",
  (event) => {
    dropped = Array.from(event.dataTransfer?.files || []).map((file) =>
      webUtils.getPathForFile(file),
    ).filter(Boolean);
    // Tell the main process directly which paths a real drop produced; the page cannot use this channel.
    ipcRenderer.send("files-dropped", dropped);
  },
  true,
);
// Passwords cross as bytes. The bridge copied them into this world; zero that copy once IPC has serialized it.
function wipeBytes(args) {
  if (args && typeof args === "object")
    for (const value of Object.values(args)) if (value instanceof Uint8Array) value.fill(0);
}
contextBridge.exposeInMainWorld("auracrypt", {
  send(channel, args) {
    try {
      if (!sends.has(channel)) throw Error("Unsupported action.");
      ipcRenderer.send(channel, args);
    } finally {
      wipeBytes(args);
    }
  },
  request(channel, ...args) {
    try {
      if (!requests.has(channel))
        return Promise.reject(Error("Unsupported request."));
      return ipcRenderer.invoke(channel, ...args);
    } finally {
      args.forEach(wipeBytes);
    }
  },
  onMessage(callback) {
    const listener = (_event, raw) => callback(raw);
    ipcRenderer.on("backend-message", listener);
    return () => ipcRenderer.removeListener("backend-message", listener);
  },
  takeDroppedPaths() {
    const paths = dropped;
    dropped = [];
    return paths;
  },
});
