// Throwaway keys and folders only: the real release key is never opened.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { encryptKey, protectKey, requireCommitted, sign, unlockKey } = require("../installer/update-signing.cjs");
const { readManifest } = require("../update-service.cjs");

const passphrase = "correct horse battery staple";
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-signing-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return { folder, privateKey, publicKeys: [publicKey.export({ type: "spki", format: "der" }).toString("base64")] };
}

test("an older key without a passphrase is refused until it is protected, then still signs", async (t) => {
  const { folder, privateKey, publicKeys } = fixture(t);
  const file = path.join(folder, "key.pem"), plain = privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(file, plain);
  assert.throws(() => unlockKey(plain, "", publicKeys), /no passphrase/);
  assert.throws(() => protectKey(file, "too short", publicKeys), /at least 16/);
  assert.throws(() => protectKey(file, passphrase), /isn't one that AuraCrypt trusts/, "a key the app doesn't trust");
  assert.equal(fs.readFileSync(file, "utf8"), plain, "a refused attempt keeps the old key");

  protectKey(file, passphrase, publicKeys);
  assert.deepEqual(fs.readdirSync(folder), ["key.pem"], "no unprotected copy is left");
  const stored = fs.readFileSync(file, "utf8");
  assert.match(stored, /BEGIN ENCRYPTED PRIVATE KEY/);
  assert.throws(() => unlockKey(stored, "wrong passphrase!", publicKeys), /Check the passphrase/);

  const exe = path.join(folder, "setup.exe");
  fs.writeFileSync(exe, "installer");
  const output = await sign(exe, { version: "1.2.3", privateKey: unlockKey(stored, passphrase, publicKeys), publicKeys });
  assert.equal(readManifest(fs.readFileSync(output, "utf8"), publicKeys).version, "1.2.3");
});

test("a release signed by any trusted key is accepted, and by no other", async (t) => {
  const main = fixture(t), backup = fixture(t), stranger = fixture(t);
  const publicKeys = [...main.publicKeys, ...backup.publicKeys], exe = path.join(main.folder, "setup.exe");
  fs.writeFileSync(exe, "installer");
  for (const { privateKey } of [main, backup]) {
    unlockKey(encryptKey(privateKey, passphrase), passphrase, publicKeys);
    const output = await sign(exe, { version: "1.2.3", privateKey, publicKeys });
    assert.equal(readManifest(fs.readFileSync(output, "utf8"), publicKeys).version, "1.2.3");
  }
  await assert.rejects(sign(exe, { version: "1.2.3", privateKey: stranger.privateKey, publicKeys }), /not signed by AuraCrypt/);
  assert.throws(() => readManifest(fs.readFileSync(path.join(main.folder, "update.json"), "utf8"), []), /not signed by AuraCrypt/);
});

test("a new key can't be stored with a short passphrase", (t) => {
  assert.throws(() => encryptKey(fixture(t).privateKey, "fifteen letters"), /at least 16/);
});

test("a release is refused while tracked files have uncommitted changes", (t) => {
  const { folder } = fixture(t);
  assert.throws(() => requireCommitted([path.join(folder, "missing")]), /could not check/);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: folder, stdio: "ignore" });
  git("init"); fs.writeFileSync(path.join(folder, "app.txt"), "one"); git("add", "."); git("commit", "-m", "first");
  fs.writeFileSync(path.join(folder, "notes.txt"), "untracked notes don't block a release");
  requireCommitted([folder]);
  fs.writeFileSync(path.join(folder, "app.txt"), "changed");
  assert.throws(() => requireCommitted([folder]), /Commit the changes/);
});

test("signing never runs without a person at a terminal to type the passphrase", () => {
  const tool = path.join(__dirname, "../installer/update-signing.cjs");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-signing-home-"));
  try {
    const result = spawnSync(process.execPath, [tool, "create"], { input: "x\n", encoding: "utf8", env: { ...process.env, USERPROFILE: home, HOME: home } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /terminal window/);
    assert.equal(fs.existsSync(path.join(home, ".auracrypt-signing", "update-private-key.pem")), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
