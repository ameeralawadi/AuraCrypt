// Signs releases so installed copies can verify an update before running it.
//   node installer/update-signing.cjs create       makes the key pair once, outside the repository; never replaces one
//   node installer/update-signing.cjs create-backup   makes a second key, to keep offline in case the first is lost
//   node installer/update-signing.cjs protect      adds a passphrase to a key made before passphrases were required
//   node installer/update-signing.cjs sign <exe>   writes update.json beside the installer
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const { PUBLIC_KEYS, hashFile, readManifest } = require("../update-service.cjs");

const keyPath = path.join(os.homedir(), ".auracrypt-signing", "update-private-key.pem");
const backupKeyPath = path.join(path.dirname(keyPath), "update-backup-private-key.pem");

function askHidden(question) {
  if (!process.stdin.isTTY) return Promise.reject(Error("Run this in a terminal window, so the passphrase can be typed."));
  return new Promise((resolve, reject) => {
    process.stdout.write(`${question}\n> `);
    const silent = new Writable({ write(_chunk, _encoding, done) { done(); } }); // the typed text itself is never shown
    process.stdin.ref?.();
    const reader = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
    let answer;
    const showStars = () => {
      readline.cursorTo(process.stdout, 0);
      readline.clearLine(process.stdout, 1);
      process.stdout.write(`> ${"*".repeat(reader.line.length)}`);
    };
    process.stdin.on("keypress", showStars); // after readline's own listener, so reader.line is up to date
    reader.once("close", () => {
      process.stdin.off("keypress", showStars);
      process.stdout.write("\n");
      process.stdin.unref?.(); // an idle input must not keep the program running once it has finished
      if (answer === undefined) reject(Error("Cancelled."));
      else resolve(answer);
    });
    reader.question("", (text) => { answer = text; reader.close(); });
  });
}
async function askNewPassphrase() {
  const passphrase = await askHidden("New passphrase for the release key (at least 16 characters; it can't be recovered). Type it and press Enter:");
  if (await askHidden("Type it again and press Enter:") !== passphrase) throw Error("The passphrases are different. Nothing was changed.");
  return passphrase;
}

function encryptKey(privateKey, passphrase) {
  // This standard key format hashes the passphrase only lightly, so its length has to carry the protection.
  if ([...passphrase].length < 16) throw Error("Use a passphrase of at least 16 characters. Nothing was changed.");
  return privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase });
}
const isProtected = (pem) => pem.includes("BEGIN ENCRYPTED PRIVATE KEY");

/** Opens a protected release key, and refuses one that installed copies would not trust. */
function unlockKey(pem, passphrase, publicKeys = PUBLIC_KEYS) {
  if (!isProtected(pem)) throw Error("The release key has no passphrase. Run: node installer/update-signing.cjs protect");
  let key;
  try { key = crypto.createPrivateKey({ key: pem, passphrase }); }
  catch { throw Error("The release key could not be opened. Check the passphrase."); }
  if (!publicKeys.includes(crypto.createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64")))
    throw Error("This release key isn't one that AuraCrypt trusts.");
  return key;
}
async function loadReleaseKey() {
  const pem = fs.readFileSync(keyPath, "utf8");
  return unlockKey(pem, isProtected(pem) ? await askHidden("Type the release key passphrase and press Enter:") : "");
}

function protectKey(file, passphrase, publicKeys = PUBLIC_KEYS) {
  const text = encryptKey(crypto.createPrivateKey(fs.readFileSync(file)), passphrase);
  unlockKey(text, passphrase, publicKeys);
  // The old key is replaced only by a complete, checked copy: losing it would strand installed copies.
  const copy = `${file}.new`;
  fs.writeFileSync(copy, text, { flush: true });
  if (fs.readFileSync(copy, "utf8") !== text) throw Error("The protected key could not be written. The old key was kept.");
  fs.renameSync(copy, file);
}

/** A signed installer must match committed code, so a test build can never pass for a release. */
function requireCommitted(folders) {
  for (const folder of folders) {
    const result = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: folder, encoding: "utf8", windowsHide: true });
    if (result.status !== 0) throw Error(`Git could not check ${folder}.`);
    if (result.stdout.trim()) throw Error(`Commit the changes in ${folder} before making a release:\n${result.stdout.trimEnd()}`);
  }
}

async function createKey(file) {
  if (fs.existsSync(file)) throw Error(`This key already exists: ${file}`);
  // The Windows profile folder already keeps other standard accounts out, so the key inherits its permissions.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(file, encryptKey(privateKey, await askNewPassphrase()), { flag: "wx" }); // wx: losing the old key would strand installed copies
  console.log(`Private key: ${file}\nPublic key for PUBLIC_KEYS in update-service.cjs: ${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`);
}

async function sign(exe, { version, privateKey, publicKeys = PUBLIC_KEYS }) {
  const payload = JSON.stringify({ version, size: fs.statSync(exe).size, sha512: await hashFile(exe) });
  const text = JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString("base64") });
  readManifest(text, publicKeys); // a key the app doesn't trust must fail here, not on users' PCs
  const output = path.join(path.dirname(exe), "update.json");
  fs.writeFileSync(output, text);
  return output;
}

module.exports = { encryptKey, loadReleaseKey, protectKey, requireCommitted, sign, unlockKey };

if (require.main === module) {
  const [command, exe] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    if (command === "create") await createKey(keyPath);
    else if (command === "create-backup") await createKey(backupKeyPath);
    else if (command === "protect") {
      if (isProtected(fs.readFileSync(keyPath, "utf8"))) throw Error("The release key already has a passphrase.");
      protectKey(keyPath, await askNewPassphrase());
      console.log("The release key now needs its passphrase. Replace any older backup copies of the key file too.");
    }
    else if (command === "sign" && exe) console.log(`Signed: ${await sign(path.resolve(exe), { version: require("../package.json").version, privateKey: await loadReleaseKey() })}`);
    else throw Error("Use: create, create-backup, protect, or sign <installer.exe>");
  }).catch((error) => { console.error(error.message); process.exit(1); });
}
