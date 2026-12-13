const { app } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { deliver } = require("./window.cjs");
const backendPath = app.isPackaged
  ? path.join(process.resourcesPath, "USB_Encryptor.exe")
  : process.env.AURACRYPT_BACKEND ||
    path.join(__dirname, "..", "..", "engine", "build-vault", "Release", "USB_Encryptor.exe");
const state = {
  cppBackend: null,
  online: false,
  everReady: false, // offline() can also mean "lost contact with a running engine", which may still have a vault open
  shutdownTimer: null,
  mounted: {
    path: "",
    mode: "",
    readOnly: false,
    sizeBytes: 0,
    usedBytes: 0,
    fileCount: 0,
  },
  pendingCreate: "",
  pendingMount: false,
  quitting: false,
  allowQuit: false,
  keyBusy: false,
};
// Passwords arrive from the page as bytes, never strings, so every copy this process holds can be zeroed.
function secretBytes(value) {
  return value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.length) : null;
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
  if (state.quitting && !["prepare_shutdown", "prepare_shutdown|if_unused", "status"].includes(command)) {
    deliver({ action: failureAction, success: false, message: "AuraCrypt is closing the vault. Wait for the result before starting another action." });
    wipe(command);
    return false;
  }
  if (!state.online || !state.cppBackend || !state.cppBackend.stdin.writable) {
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
    state.cppBackend.stdin.write(line, () => line.fill(0)); // zeroed only once it has been written
  } else state.cppBackend.stdin.write(command + "\n");
  return true;
}
function backendMessage(message, { listVaults, updateExitRefused }) {
  if (message.status === "ready") state.online = state.everReady = true;
  if (typeof message.mountedPath === "string") {
    state.mounted = {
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
    if (message.success) message.path = state.pendingCreate;
    state.pendingCreate = "";
  }
  if (message.action === "vault_mounted") state.pendingMount = false;
  if (["status", "vault_shutdown", "vault_dismounted", "vault_mounted"].includes(message.action))
    deliver({ action: "vault_list", success: true, vaults: listVaults() });
  if (message.action === "vault_shutdown" && state.quitting) {
    clearTimeout(state.shutdownTimer);
    state.shutdownTimer = null;
    if (message.success && state.cppBackend) {
      state.cppBackend.once("close", () => { state.allowQuit = true; app.quit(); });
      // Do not signal EOF until the native host has acknowledged durable close.
      state.cppBackend.stdin.end("exit\n");
    } else {
      state.quitting = false;
      updateExitRefused(message.message);
    }
  }
  deliver(message);
}
function offline(message) {
  state.online = false;
  state.mounted = {
    path: "",
    mode: "",
    readOnly: false,
    sizeBytes: 0,
    usedBytes: 0,
    fileCount: 0,
  };
  if (state.pendingCreate) {
    deliver({ action: "vault_created", success: false, message });
    state.pendingCreate = "";
  }
  if (state.pendingMount) {
    deliver({ action: "vault_mounted", success: false, message });
    state.pendingMount = false;
  }
  deliver({ action: "backend_status", success: false, message });
}
function startBackend({ listVaults, updateExitRefused }) {
  // Only use the repaired engine, never silently fall back to an older incompatible build.
  if (!fs.existsSync(backendPath)) {
    offline(
      "The vault engine is missing. Check the setup guide or restore the application files.",
    );
    return;
  }
  state.cppBackend = spawn(backendPath, ["--vault-only"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  state.cppBackend.stdout.setEncoding("utf8");
  state.cppBackend.stdout.on("data", (chunk) => {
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
      backendMessage(message, { listVaults, updateExitRefused });
    }
  });
  state.cppBackend.stderr.on("data", () => {
    /* Never forward or persist commands/passwords. */
  });
  state.cppBackend.stdin.on("error", () =>
    offline("Lost the connection to the vault engine."),
  );
  state.cppBackend.on("error", () =>
    offline(
      "Could not start the vault engine. Restart AuraCrypt or check the setup guide in Settings.",
    ),
  );
  state.cppBackend.on("close", (code) => {
    if (state.shutdownTimer) updateExitRefused(); // it stopped without confirming that the vault was saved
    clearTimeout(state.shutdownTimer);
    state.shutdownTimer = null;
    state.cppBackend = null;
    offline(`Vault engine closed (code ${code}).`);
  });
}
function canLock() {
  return !!state.mounted.path && !state.pendingCreate && !state.pendingMount && !state.quitting;
}
module.exports = { backendPath, state, secretBytes, wipe, secretCommand, send, canLock, startBackend };
