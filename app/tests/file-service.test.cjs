const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { runFileOperation } = require("../file-service.cjs");
const { fromStat } = require("../file-identity.cjs");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, ".runs");
async function fixture(fn) {
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, "files-"));
  try {
    await fn(folder);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}
const backendPath = path.resolve(
  __dirname,
  "../../engine/build-vault/Release/USB_Encryptor.exe",
);
test("legacy shred preflight retains exit 1 while v2 uses rejected exit 2", () =>
  fixture(async (folder) => {
    const absent = path.join(folder, "does-not-exist.txt");
    for (const args of [["--shred-job", absent, "1"], ["--shred-job", absent, "3"]]) {
      const result = spawnSync(backendPath, args, { windowsHide: true, encoding: "utf8" });
      assert.equal(result.status, 1, result.stderr);
    }
    const result = spawnSync(backendPath, ["--shred-job-v2", absent, "1", "0", "0", "0", "0"], { windowsHide: true });
    assert.equal(result.status, 2);
  }));
test("encrypt/decrypt preserves originals and restores the original Unicode filename and content", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "private مرحبا.txt");
    const original = Buffer.concat([
      crypto.randomBytes(1024 * 1024 + 37),
      Buffer.from("private text"),
    ]);
    await fs.writeFile(source, original);
    const options = {
      backendPath,
      env: { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "key") },
    };
    const encrypted = await runFileOperation({
      ...options,
      action: "encrypt",
      path: source,
    });
    assert.deepEqual(await fs.readFile(source), original);
    assert.equal(encrypted.originalDisposition, "retained");
    assert.equal(path.extname(encrypted.output), ".AuraCrypt");
    assert.notDeepEqual(await fs.readFile(encrypted.output), original);
    const recovered = await runFileOperation({
      ...options,
      action: "decrypt",
      path: encrypted.output,
    });
    assert.notEqual(recovered.output, source);
    assert.deepEqual(await fs.readFile(recovered.output), original);
    assert.deepEqual(await fs.readFile(source), original);
    assert.ok((await fs.stat(encrypted.output)).isFile());
  }));

function fileOptions(folder) {
  return {
    backendPath,
    env: { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "key") },
  };
}
// Runs hook just before file-service inspects a path that `match` accepts.
async function withLstatHook(match, hook, fn) {
  const lstat = fs.lstat;
  fs.lstat = async (target, options) => {
    if (match(target, options)) await hook(target);
    return lstat(target, options);
  };
  try { return await fn(); } finally { fs.lstat = lstat; }
}
// The second identity check of the source is the one right before recycling.
const beforeRecycleCheck = (source) => {
  let seen = 0;
  return (target, options) => target === source && options?.bigint && ++seen === 2;
};
const isEncryptedOutput = (target, options) => !options && /\.auracrypt$/i.test(target);
async function leftovers(folder) {
  return (await fs.readdir(folder)).filter((name) => name.startsWith("~AuraCrypt-partial-"));
}

test("removing originals requires Recycle Bin support and the reviewed identity before processing", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "reviewed.txt");
    await fs.writeFile(source, "retain");
    const options = { ...fileOptions(folder), backendPath: "missing-worker.exe", action: "encrypt", path: source, keepOriginals: false };
    await assert.rejects(runFileOperation(options), /Recycle Bin support/);
    await assert.rejects(runFileOperation({ ...options, recycleOriginal: () => {} }), /approved identity/);
    const approvedIdentity = fromStat(await fs.lstat(source, { bigint: true }));
    await fs.rename(source, source + ".old");
    await fs.writeFile(source, "replacement");
    await assert.rejects(runFileOperation({ ...options, approvedIdentity, recycleOriginal: () => {} }), /changed/);
    assert.deepEqual((await fs.readdir(folder)).sort(), ["reviewed.txt", "reviewed.txt.old"]);
  }));

test("encrypt and decrypt recycle only after the verified output exists", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "private مرحبا.bin");
    const bytes = crypto.randomBytes(8193);
    await fs.writeFile(source, bytes);
    const recycled = path.join(folder, "recycled");
    await fs.mkdir(recycled);
    let calls = 0, expectedOutput;
    const recycleOriginal = async (original) => {
      calls++;
      assert.deepEqual(await leftovers(folder), []);
      assert.ok(await expectedOutput());
      await fs.rename(original, path.join(recycled, path.basename(original)));
    };
    expectedOutput = async () => (await fs.readdir(folder)).some((name) => /\.AuraCrypt$/.test(name));
    const encrypted = await runFileOperation({ ...fileOptions(folder), action: "encrypt", path: source,
      keepOriginals: false, approvedIdentity: fromStat(await fs.lstat(source, { bigint: true })), recycleOriginal });
    assert.equal(encrypted.originalDisposition, "recycled");
    await assert.rejects(fs.stat(source), { code: "ENOENT" });
    expectedOutput = async () => (await fs.readFile(source)).equals(bytes);
    const recovered = await runFileOperation({ ...fileOptions(folder), action: "decrypt", path: encrypted.output,
      keepOriginals: false, approvedIdentity: fromStat(await fs.lstat(encrypted.output, { bigint: true })), recycleOriginal });
    assert.equal(recovered.originalDisposition, "recycled");
    assert.equal(recovered.output, source);
    assert.deepEqual(await fs.readFile(recovered.output), bytes);
    assert.deepEqual(await fs.readFile(path.join(recycled, path.basename(source))), bytes);
    assert.equal(calls, 2);
  }));

test("a changed original keeps its verified output and warns without recycling", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "changed.txt"), bytes = Buffer.from("reviewed bytes");
    await fs.writeFile(source, bytes);
    const approvedIdentity = fromStat(await fs.lstat(source, { bigint: true }));
    let calls = 0;
    const result = await withLstatHook(beforeRecycleCheck(source),
      () => fs.writeFile(source, "new content from another writer"),
      () => runFileOperation({ ...fileOptions(folder), action: "encrypt", path: source, keepOriginals: false,
        approvedIdentity, recycleOriginal: () => { calls++; } }));
    assert.equal(calls, 0);
    assert.equal(result.originalDisposition, "retained-warning");
    assert.match(result.warning, /changed|checked/);
    assert.equal(await fs.readFile(source, "utf8"), "new content from another writer");
    const recovered = await runFileOperation({ ...fileOptions(folder), action: "decrypt", path: result.output });
    assert.deepEqual(await fs.readFile(recovered.output), bytes);
  }));

test("a same-content replacement after publication is not recycled under the old approval", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "replaced.txt"), bytes = Buffer.from("identical file contents");
    await fs.writeFile(source, bytes);
    const approvedIdentity = fromStat(await fs.lstat(source, { bigint: true }));
    let calls = 0;
    const result = await withLstatHook(beforeRecycleCheck(source), async () => {
      await fs.rename(source, source + ".reviewed");
      await fs.writeFile(source, bytes);
    }, () => runFileOperation({ ...fileOptions(folder), action: "encrypt", path: source, keepOriginals: false,
      approvedIdentity, recycleOriginal: () => { calls++; } }));
    assert.equal(calls, 0);
    assert.equal(result.originalDisposition, "retained-warning");
    assert.deepEqual(await fs.readFile(source), bytes);
    assert.deepEqual(await fs.readFile(source + ".reviewed"), bytes);
    assert.ok((await fs.stat(result.output)).isFile());
  }));

for (const failure of ["damaged", "removed"])
  test(`a ${failure} encrypted output is rejected before recycling and the original is kept`, () =>
    fixture(async (folder) => {
      const source = path.join(folder, "retain.txt"), bytes = Buffer.from("retain this original");
      await fs.writeFile(source, bytes);
      const approvedIdentity = fromStat(await fs.lstat(source, { bigint: true }));
      let calls = 0;
      await withLstatHook(isEncryptedOutput, async (output) => {
        if (failure === "removed") return fs.unlink(output);
        const data = await fs.readFile(output);
        data[data.length - 3] ^= 1;
        await fs.writeFile(output, data);
      }, () => assert.rejects(runFileOperation({ ...fileOptions(folder), action: "encrypt", path: source,
        keepOriginals: false, approvedIdentity, recycleOriginal: () => { calls++; } }),
        // A damaged copy is caught by the in-memory verification; a removed one before it.
        failure === "damaged" ? /damaged|incomplete|verification failed/i : { code: "ENOENT" }));
      assert.equal(calls, 0);
      assert.deepEqual(await fs.readFile(source), bytes);
      // An output that failed verification must not be left looking like a valid one.
      assert.deepEqual((await fs.readdir(folder)).filter((name) => /\.auracrypt$/i.test(name)), []);
      assert.deepEqual(await leftovers(folder), []);
    }));

test("crypto failure never recycles input; Recycle Bin failure preserves successful output with warning", () =>
  fixture(async (folder) => {
    const invalid = path.join(folder, "invalid.AuraCrypt");
    await fs.writeFile(invalid, "not encrypted data");
    let calls = 0;
    await assert.rejects(runFileOperation({ ...fileOptions(folder), action: "decrypt", path: invalid,
      keepOriginals: false, approvedIdentity: fromStat(await fs.lstat(invalid, { bigint: true })),
      recycleOriginal: () => { calls++; } }));
    assert.equal(calls, 0);
    assert.equal(await fs.readFile(invalid, "utf8"), "not encrypted data");
    const source = path.join(folder, "retain.txt");
    await fs.writeFile(source, "retain after trash failure");
    const result = await runFileOperation({ ...fileOptions(folder), action: "encrypt", path: source,
      keepOriginals: false, approvedIdentity: fromStat(await fs.lstat(source, { bigint: true })),
      recycleOriginal: async () => { calls++; throw Error("injected trash failure"); } });
    assert.equal(calls, 1);
    assert.equal(result.originalDisposition, "retained-warning");
    assert.match(result.warning, /could not be confirmed/);
    assert.equal(await fs.readFile(source, "utf8"), "retain after trash failure");
    const recovered = await runFileOperation({ ...fileOptions(folder), action: "decrypt", path: result.output });
    assert.equal(await fs.readFile(recovered.output, "utf8"), "retain after trash failure");
  }));

test("encrypt and decrypt write nothing outside the selected file's folder", () =>
  fixture(async (folder) => {
    // The worker's and this process's temporary folder both point at an empty folder that must stay empty.
    const temp = path.join(folder, "temp");
    await fs.mkdir(temp);
    const savedTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    Object.assign(process.env, { TEMP: temp, TMP: temp });
    const options = { ...fileOptions(folder), env: { ...fileOptions(folder).env, TEMP: temp, TMP: temp } };
    try {
      assert.equal(os.tmpdir(), temp);
      const source = path.join(folder, "secret.txt"), bytes = Buffer.from("plaintext that must stay in one place");
      await fs.writeFile(source, bytes);
      const listing = async () => (await fs.readdir(folder)).filter((name) => name !== "key" && name !== "temp").sort();
      const before = await listing();
      const encrypted = await runFileOperation({ ...options, action: "encrypt", path: source });
      const recovered = await runFileOperation({ ...options, action: "decrypt", path: encrypted.output });
      assert.equal(path.dirname(encrypted.output), folder);
      assert.equal(recovered.output, path.join(folder, "secret (decrypted 1).txt"));
      assert.deepEqual(await fs.readFile(recovered.output), bytes);
      assert.deepEqual(await listing(),
        [...before, path.basename(encrypted.output), path.basename(recovered.output)].sort());
      assert.deepEqual(await fs.readdir(temp), []);
    } finally {
      for (const [name, value] of Object.entries(savedTemp))
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }));

test("a missing worker reports its error and leaves the original and folder unchanged", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "worker-error.txt");
    await fs.writeFile(source, "retain after worker error");
    await assert.rejects(runFileOperation({ ...fileOptions(folder),
      backendPath: path.join(folder, "missing-worker.exe"), action: "encrypt", path: source,
    }), { code: "ENOENT" });
    assert.equal(await fs.readFile(source, "utf8"), "retain after worker error");
    assert.deepEqual(await fs.readdir(folder), ["worker-error.txt"]);
  }));
test("damaged encrypted data is rejected while its original container remains", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "sample.bin");
    await fs.writeFile(source, crypto.randomBytes(8192));
    const options = {
      backendPath,
      env: { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "key") },
    };
    const encrypted = await runFileOperation({
      ...options,
      action: "encrypt",
      path: source,
    });
    const data = await fs.readFile(encrypted.output);
    data[data.length - 5] ^= 128;
    await fs.writeFile(encrypted.output, data);
    await assert.rejects(
      runFileOperation({
        ...options,
        action: "decrypt",
        path: encrypted.output,
      }),
    );
    assert.deepEqual(await fs.readFile(encrypted.output), data);
  }));
test("a name block moved onto another file's data is rejected and nothing is published", () =>
  fixture(async (folder) => {
    const options = fileOptions(folder);
    const encrypt = async (name) => {
      const source = path.join(folder, name);
      await fs.writeFile(source, crypto.randomBytes(4096));
      return fs.readFile((await runFileOperation({ ...options, action: "encrypt", path: source })).output);
    };
    const a = await encrypt("invoice.pdf"), b = await encrypt("other.bin");
    assert.equal(a.subarray(0, 8).toString("latin1"), "AMORI03\0");
    // v3 header: magic(8) | fileId(16) | u32 name block size | name block
    const headerEnd = (file) => 28 + file.readUInt32LE(24);
    const spliced = path.join(folder, "spliced.AuraCrypt");
    await fs.writeFile(spliced, Buffer.concat([a.subarray(0, headerEnd(a)), b.subarray(headerEnd(b))]));
    const before = (await fs.readdir(folder)).sort();
    await assert.rejects(runFileOperation({ ...options, action: "decrypt", path: spliced }));
    // Nothing was published under invoice.pdf's name, and no staging folder was left.
    assert.deepEqual((await fs.readdir(folder)).sort(), before);
  }));
for (const passes of [3, 7])
  test(`${passes}-pass standalone shredding removes only the selected disposable file`, () =>
    fixture(async (folder) => {
      const source = path.join(folder, "remove.txt"),
        keep = path.join(folder, "keep.txt");
      await fs.writeFile(source, "temporary fixture");
      await fs.writeFile(keep, "keep");
      await runFileOperation({
        backendPath,
        action: "shredding",
        path: source,
        passes,
        approvedIdentity: fromStat(await fs.lstat(source, { bigint: true })),
      });
      await assert.rejects(fs.stat(source));
      assert.equal(await fs.readFile(keep, "utf8"), "keep");
    }));
test("shred rejects a replaced selected file without touching the replacement", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "reviewed.txt");
    const bytes = Buffer.from("same length original data");
    await fs.writeFile(source, bytes);
    const approvedIdentity = fromStat(await fs.lstat(source, { bigint: true }));
    await fs.rename(source, source + ".old");
    const replacement = Buffer.alloc(bytes.length, 65);
    await fs.writeFile(source, replacement);
    await assert.rejects(runFileOperation({
      backendPath, action: "shredding", path: source, passes: 3, approvedIdentity,
    }), /changed|identity|review|shred/i);
    assert.deepEqual(await fs.readFile(source), replacement);
    assert.deepEqual(await fs.readFile(source + ".old"), bytes);
  }));

test("shred requires an exact reviewed identity before spawning a worker", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "unapproved.txt");
    await fs.writeFile(source, "retain");
    await assert.rejects(runFileOperation({
      backendPath: "missing-worker.exe", action: "shredding", path: source, passes: 3,
    }), /approved identity/);
    assert.equal(await fs.readFile(source, "utf8"), "retain");
  }));
test("empty files, image bytes, archives and data crossing the 16 MB chunk boundary round-trip", () =>
  fixture(async (folder) => {
    const options = {
      backendPath,
      env: { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "key") },
    };
    const examples = [
      ["empty.txt", Buffer.alloc(0)],
      [
        "picture.png",
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jC8AAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      [
        "archive.zip",
        Buffer.from("504b0506000000000000000000000000000000000000", "hex"),
      ],
      ["large.bin", crypto.randomBytes(16 * 1024 * 1024 + 97)],
    ];
    for (const [name, bytes] of examples) {
      const source = path.join(folder, name);
      await fs.writeFile(source, bytes);
      const encrypted = await runFileOperation({
        ...options,
        action: "encrypt",
        path: source,
      });
      const renamed = encrypted.output.replace(".AuraCrypt", ".auracrypt");
      await fs.rename(encrypted.output, renamed);
      const decrypted = await runFileOperation({
        ...options,
        action: "decrypt",
        path: renamed,
      });
      assert.deepEqual(await fs.readFile(decrypted.output), bytes);
      assert.deepEqual(await fs.readFile(source), bytes);
    }
  }));
test("malformed metadata and a partial chunk are rejected without publishing plaintext", () =>
  fixture(async (folder) => {
    const source = path.join(folder, "source.txt");
    await fs.writeFile(source, "private content");
    const options = {
      backendPath,
      env: { ...process.env, AURACRYPT_FILE_KEY_DIR: path.join(folder, "key") },
    };
    const encrypted = await runFileOperation({
      ...options,
      action: "encrypt",
      path: source,
    });
    const valid = await fs.readFile(encrypted.output);
    for (const corrupt of [
      Buffer.from(valid),
      valid.subarray(0, valid.length - 1),
    ]) {
      if (corrupt.length === valid.length) corrupt.writeUInt32LE(1, 8);
      await fs.writeFile(encrypted.output, corrupt);
      await assert.rejects(
        runFileOperation({
          ...options,
          action: "decrypt",
          path: encrypted.output,
        }),
      );
      assert.ok(
        !(await fs.readdir(folder)).some((name) => name.includes("(decrypted")),
      );
      assert.deepEqual(await leftovers(folder), []);
    }
  }));
