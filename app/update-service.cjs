// Finds, downloads and verifies AuraCrypt updates. Nothing here runs until the user asks for a check or turns checks on.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPOSITORY = "ameeralawadi/AuraCrypt";
// Ed25519, SPKI DER in base64. A release signed by the private half of any one of these is accepted (installer/update-signing.cjs).
// Installed copies keep the list they were built with, so removing a key strands copies that know no other.
const PUBLIC_KEYS = [
  "MCowBQYDK2VwAyEA7i1lCXCHkWsmXLL8vrFAbVXMMZkqjnwiIoXBcIeMi/k=",
  "MCowBQYDK2VwAyEA4bKIBO+EOW1OB9HpdzIgF+OwP+zdyHTmX/J99Rakq44=", // backup, kept offline
];
const MAX_INSTALLER_BYTES = 1024 ** 3;
const STALL_MS = 30000;

function versionParts(value) {
  const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}
function isNewer(candidate, current) {
  const a = versionParts(candidate), b = versionParts(current);
  if (!a || !b) return false;
  const i = a.findIndex((part, index) => part !== b[index]);
  return i !== -1 && a[i] > b[i];
}
const releaseNotesUrl = (version) => `https://github.com/${REPOSITORY}/releases/tag/v${version}`;

async function hashFile(file) {
  const hash = crypto.createHash("sha512");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Returns the signed facts about a release, or throws. Nothing in the file is used before its signature is checked. */
function readManifest(text, publicKeys = PUBLIC_KEYS) {
  const { payload, signature } = JSON.parse(text);
  const signedBy = (publicKey) => crypto.verify(null, Buffer.from(payload),
    crypto.createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }), Buffer.from(signature, "base64"));
  if (typeof payload !== "string" || typeof signature !== "string" || !publicKeys.some(signedBy))
    throw Error("The update is not signed by AuraCrypt.");
  const { version, size, sha512 } = JSON.parse(payload);
  if (!versionParts(version) || !Number.isSafeInteger(size) || size < 1 || size > MAX_INSTALLER_BYTES || !/^[0-9a-f]{128}$/.test(sha512))
    throw Error("The update details are invalid.");
  return { version, size, sha512 };
}

/**
 * States: idle, checking, current, unpublished (no release was found online), offline, available, waiting (a file job is running), downloading,
 * confirm (a vault is open and the user hasn't agreed to lock it), restarting, failed.
 * finished: the version a previous run tried to install, if any.
 */
function createUpdater({ version, finished, fetch, isBusy, openVault, install, onState, publicKeys = PUBLIC_KEYS, pollMs = 500 }) {
  let state = { status: "idle", current: version, version: "", percent: 0, vault: "", message: "", updated: "" };
  if (finished === version) state.updated = version;
  else if (isNewer(finished, version)) state = { ...state, status: "failed", version: finished };
  let running = null, download = null, approvedVault = "", askedVault = "";

  function set(change) {
    state = { ...state, message: "", ...change };
    onState(state);
  }
  function discard() {
    if (download) fs.rmSync(download.folder, { recursive: true, force: true, maxRetries: 3 });
    download = null;
  }

  // Aborts when no data arrives for STALL_MS, and refuses a body longer than limit.
  async function read(url, limit, signal, onChunk) {
    const stall = new AbortController();
    const stop = () => stall.abort();
    let timer = setTimeout(stop, STALL_MS);
    signal?.addEventListener("abort", stop);
    try {
      signal?.throwIfAborted();
      const response = await fetch(url, {
        signal: stall.signal, credentials: "omit", cache: "no-store",
        headers: { "User-Agent": "AuraCrypt" }, // GitHub requires one; the default would add Windows and app details
      });
      if (!response.ok) return response.status;
      let received = 0;
      for await (const chunk of response.body) {
        clearTimeout(timer);
        timer = setTimeout(stop, STALL_MS);
        received += chunk.length;
        if (received > limit) throw Error("The server sent more data than expected.");
        await onChunk(Buffer.from(chunk), received);
      }
      return response.status;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      stall.abort(); // closes the connection if the body was refused part-way
    }
  }
  async function readText(url, limit, signal) {
    const parts = [];
    const status = await read(url, limit, signal, (chunk) => { parts.push(chunk); });
    return { status, text: Buffer.concat(parts).toString("utf8") };
  }

  async function check() {
    if (!["idle", "current", "unpublished", "offline"].includes(state.status)) return; // a known or failed update stays on screen until acted on
    set({ status: "checking" });
    try {
      const { status, text } = await readText(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, 4 * 1024 ** 2);
      if (status === 404) return set({ status: "unpublished" }); // none yet, or the project page moved: never claim this is the newest
      const latest = status === 200 ? /^v(.+)$/.exec(JSON.parse(text).tag_name)?.[1] : "";
      if (!latest || !versionParts(latest)) throw Error("Unexpected answer.");
      set(isNewer(latest, version) ? { status: "available", version: latest } : { status: "current" });
    } catch {
      set({ status: "offline" });
    }
  }

  async function fetchUpdate(signal) {
    const wanted = state.version;
    const base = `https://github.com/${REPOSITORY}/releases/download/v${wanted}/`;
    const { status, text } = await readText(`${base}update.json`, 16384, signal);
    if (status !== 200) throw Error("The update details could not be downloaded.");
    const manifest = readManifest(text, publicKeys);
    // The signed version decides, so an old signed release can't be served under a new name.
    if (manifest.version !== wanted || !isNewer(manifest.version, version)) throw Error("This is not a newer version.");
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-update-"));
    download = { ...manifest, folder, file: path.join(folder, `AuraCrypt-Setup-${wanted}.exe`) };
    const output = await fs.promises.open(download.file, "wx");
    try {
      const result = await read(`${base}AuraCrypt-Setup-${wanted}.exe`, manifest.size, signal, async (chunk, received) => {
        await output.writeFile(chunk);
        const percent = Math.floor((received / manifest.size) * 100);
        if (percent !== state.percent) set({ percent });
      });
      if (result !== 200) throw Error("The update could not be downloaded.");
    } finally {
      await output.close();
    }
  }

  const needsConsent = () => { const vault = openVault(); return !!vault && vault.path !== approvedVault; };

  async function run() {
    if (running || !state.version) return;
    const { signal } = (running = new AbortController());
    try {
      for (;;) {
        while (isBusy()) {
          if (state.status !== "waiting") set({ status: "waiting" });
          await new Promise((resolve) => setTimeout(resolve, pollMs));
          signal.throwIfAborted();
        }
        if (needsConsent()) {
          const vault = openVault();
          askedVault = vault.path;
          return set({ status: "confirm", vault: vault.name });
        }
        if (!download) {
          set({ status: "downloading", percent: 0 });
          await fetchUpdate(signal);
        }
        // Checked here, not only after downloading: the file waits in a folder other programs can write to.
        if (await hashFile(download.file) !== download.sha512) throw Error("The update was changed or damaged.");
        signal.throwIfAborted();
        if (isBusy() || needsConsent()) continue; // a job or vault was started during the download
        set({ status: "restarting" });
        return install({ file: download.file, version: download.version, sha512: download.sha512 });
      }
    } catch {
      discard();
      set({ status: signal.aborted ? "available" : "failed" });
    } finally {
      running = null;
    }
  }

  return {
    state: () => state,
    check,
    start() {
      if (!["available", "failed"].includes(state.status)) return;
      approvedVault = "";
      return run();
    },
    confirm() {
      if (state.status !== "confirm") return;
      approvedVault = askedVault;
      return run();
    },
    cancel() {
      if (running) return running.abort();
      if (state.status !== "confirm") return;
      discard();
      set({ status: "available" });
    },
    /** The install could not start, for example because the open vault could not be locked. The verified download is kept. */
    fail(message) { set({ status: "failed", message }); },
  };
}

module.exports = { PUBLIC_KEYS, createUpdater, hashFile, isNewer, readManifest, releaseNotesUrl, versionParts };
