const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { keyWorker, exportBackup, importBackup, fromHexRecord } = require("../key-service.cjs");
const { runFileOperation } = require("../file-service.cjs");
const backendPath = path.resolve(
  __dirname,
  "../../engine/build-vault/Release/USB_Encryptor.exe",
);
test("password-protected key backup restores decryption to a fresh key directory; failed restores preserve the current key", async () => {
  const root = path.join(__dirname, ".runs");
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, "key-"));
  const env = {
      ...process.env,
      AURACRYPT_FILE_KEY_DIR: path.join(folder, "original"),
    },
    fresh = {
      ...process.env,
      AURACRYPT_FILE_KEY_DIR: path.join(folder, "fresh"),
    };
  try {
    assert.equal(
      JSON.parse(await keyWorker(backendPath, ["state"], "", env)).exists,
      false,
    );
    await keyWorker(backendPath, ["create"], "", env);
    await keyWorker(backendPath, ["verify"], "", env);
    const source = path.join(folder, "recovery.txt");
    await fs.writeFile(source, "Recover this exact content.");
    const encrypted = await runFileOperation({
      backendPath,
      env,
      action: "encrypt",
      path: source,
      temporaryRoot: folder,
    });
    const backup = path.join(folder, "recovery.acbackup"),
      password = Buffer.from("Long backup password 2026");
    const keyTempFolders = async () => (await fs.readdir(require("node:os").tmpdir())).filter((name) => name.startsWith("auracrypt-key-"));
    const tempBefore = await keyTempFolders();
    await exportBackup({ backendPath, env, destination: backup, password });
    const record = JSON.parse(await fs.readFile(backup, "utf8"));
    assert.equal(record.format, "AuraCrypt key backup");
    assert.equal(record.data.length > 30, true);
    await assert.rejects(
      importBackup({
        backendPath,
        env: fresh,
        source: backup,
        password: Buffer.from("Incorrect backup password"),
      }),
      /wrong|damaged/,
    );
    assert.equal(
      JSON.parse(await keyWorker(backendPath, ["state"], "", fresh)).exists,
      false,
    );
    await importBackup({ backendPath, env: fresh, source: backup, password });
    // The 76-byte key record travels over the worker's pipes: no temporary key folder is ever created.
    assert.deepEqual(await keyTempFolders(), tempBefore);
    await keyWorker(backendPath, ["verify"], "", fresh);
    const recovered = await runFileOperation({
      backendPath,
      env: fresh,
      action: "decrypt",
      path: encrypted.output,
      temporaryRoot: folder,
    });
    assert.equal(
      await fs.readFile(recovered.output, "utf8"),
      "Recover this exact content.",
    );
    const current = path.join(folder, "fresh", ".AuraCrypt_master.key"),
      before = await fs.readFile(current);
    await assert.rejects(
      importBackup({
        backendPath,
        env: fresh,
        source: backup,
        password,
        pin: "1234",
      }),
      /PIN|restore/,
    );
    assert.deepEqual(await fs.readFile(current), before);
    // New backups need at least 12 characters; nothing is written for a short password.
    const short = path.join(folder, "short.acbackup");
    await assert.rejects(exportBackup({ backendPath, env, destination: short, password: Buffer.from("a") }), /at least 12 characters/);
    await assert.rejects(fs.stat(short), { code: "ENOENT" });
    // Backups made before the minimum, with a 1-character password, must stay importable.
    const exported = await keyWorker(backendPath, ["export"], "", env, null, true);
    const plaintext = fromHexRecord(exported);
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    const wrapKey = crypto.scryptSync(Buffer.from("a"), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const cipher = crypto.createCipheriv("aes-256-gcm", wrapKey, iv);
    cipher.setAAD(Buffer.from("AuraCrypt key backup v1"));
    const sealed = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const legacy = path.join(folder, "legacy-short.acbackup");
    await fs.writeFile(legacy, JSON.stringify({ format: "AuraCrypt key backup", version: 1, salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: sealed.toString("base64") }));
    const older = { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "older") };
    await importBackup({ backendPath, env: older, source: legacy, password: Buffer.from("a") });
    await keyWorker(backendPath, ["verify"], "", older);
    record.tag = crypto.randomBytes(16).toString("base64");
    const damaged = path.join(folder, "damaged.acbackup");
    await fs.writeFile(damaged, JSON.stringify(record));
    await assert.rejects(
      importBackup({ backendPath, env: fresh, source: damaged, password }),
      /wrong|damaged/,
    );
    assert.deepEqual(await fs.readFile(current), before);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test("the key record crosses the worker's pipes as hex; old file forms and malformed records are refused", async () => {
  const { toHex, fromHexRecord } = require("../key-service.cjs");
  const root = path.join(__dirname, ".runs");
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, "key-pipe-"));
  const source = { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "source") };
  const target = { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "target") };
  const hasKey = async (env) => JSON.parse(await keyWorker(backendPath, ["state"], "", env)).exists;
  try {
    await keyWorker(backendPath, ["create"], "", source);
    // The old "write the record to this file" forms are gone: refused, and nothing is written.
    const leaked = path.join(folder, "leaked.bin");
    await assert.rejects(keyWorker(backendPath, ["export", leaked], "", source));
    await assert.rejects(fs.stat(leaked), { code: "ENOENT" });
    await assert.rejects(keyWorker(backendPath, ["import", leaked], "", target));
    // Malformed records never replace or create a key.
    for (const bad of ["", "ab", "zz".repeat(76), "0".repeat(151), "0".repeat(153)])
      await assert.rejects(keyWorker(backendPath, ["import"], "", target, Buffer.from(bad || " ")));
    assert.equal(await hasKey(target), false);
    // A real export round-trips, also in uppercase, and restores a working key.
    const output = await keyWorker(backendPath, ["export"], "", source, null, true);
    const record = fromHexRecord(output);
    assert.equal(record?.length, 76);
    assert.deepEqual(fromHexRecord(Buffer.concat([toHex(record), Buffer.from("\r\n")])), record);
    await keyWorker(backendPath, ["import"], "", target, Buffer.from(toHex(record).toString().toUpperCase()));
    assert.equal(await hasKey(target), true);
    await keyWorker(backendPath, ["verify"], "", target);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});
