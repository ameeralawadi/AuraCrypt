const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { createVaultLibrary, writeFileAtomic } = require("../vault-library.cjs");

function loadRendererHelper(name) {
  const ts = require("typescript"), vm = require("node:vm"), exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path.join(__dirname, "../src", name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports },
  );
  return exports;
}
test("external vaults persist discovery; deletion refuses active or changed targets and affects only the confirmed container", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aura-library-"));
  try {
    const vault = path.join(root, "External.vault"),
      other = path.join(root, "Other.vault"),
      registryPath = path.join(root, "prefs", "library.json");
    fs.writeFileSync(vault, Buffer.alloc(131072));
    fs.writeFileSync(other, Buffer.alloc(131072));
    const removed = [];
    const options = {
      directories: [],
      registryPath,
      trash: async (file) => {
        removed.push(file);
        fs.renameSync(file, file + ".trashed");
      },
    };
    const library = createVaultLibrary(options);
    const item = library.add(vault, {});
    assert.equal(item.name, "External");
    assert.equal(createVaultLibrary(options).list({}).length, 1);
    await assert.rejects(library.remove(other, "Other", {}, item.deleteToken), /listed/);
    await assert.rejects(library.remove(vault, "wrong", {}, item.deleteToken), /exact name/);
    await assert.rejects(
      library.remove(vault, "External", { path: vault }, item.deleteToken),
      /Close/,
    );
    assert.equal(removed.length, 0);
    fs.appendFileSync(vault, "changed");
    await assert.rejects(library.remove(vault, "External", {}, item.deleteToken), /changed/);
    const refreshed = library.list({})[0];
    await library.remove(vault, "External", {}, refreshed.deleteToken);
    assert.deepEqual(removed, [vault]);
    assert.equal(fs.existsSync(other), true);
    assert.equal(createVaultLibrary(options).list({}).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("saved lists are replaced whole: a failed save keeps the old file and leaves no temporary copies", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aura-atomic-"));
  try {
    const target = path.join(root, "library.json");
    writeFileAtomic(target, '["first"]');
    writeFileAtomic(target, '["second"]');
    assert.equal(fs.readFileSync(target, "utf8"), '["second"]');
    // A directory in the way makes the final swap fail after the temporary copy was written.
    const blocked = path.join(root, "blocked.json");
    fs.mkdirSync(path.join(blocked, "inside"), { recursive: true });
    assert.throws(() => writeFileAtomic(blocked, '["third"]'));
    assert.equal(fs.statSync(blocked).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(root).sort(), ["blocked.json", "library.json"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("polling cannot transfer an open delete approval to a replacement container", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aura-approval-"));
  try {
    const vault = path.join(root, "Review.vault");
    fs.writeFileSync(vault, Buffer.alloc(131072, 1));
    const removed = [];
    const library = createVaultLibrary({
      directories: [root], registryPath: path.join(root, "prefs", "library.json"),
      trash: async (file) => { removed.push(file); fs.renameSync(file, file + ".trashed"); },
    });
    const reviewed = library.list({})[0];
    // Keep A alive so Windows cannot recycle its ID for B.
    fs.renameSync(vault, vault + ".original");
    fs.writeFileSync(vault, Buffer.alloc(131072, 2));
    const replacement = library.list({})[0];
    await assert.rejects(
      library.remove(vault, reviewed.name, {}, reviewed.deleteToken), /changed|review/i,
    );
    assert.deepEqual(removed, []);
    assert.equal(fs.readFileSync(vault)[0], 2);
    assert.notEqual(replacement.deleteToken, reviewed.deleteToken);
    // Repeated unchanged refreshes do not invalidate a current review.
    assert.equal(library.list({})[0].deleteToken, replacement.deleteToken);
    await assert.rejects(library.remove(vault, reviewed.name, {}), /review|confirm/i);
    await library.remove(vault, replacement.name, {}, replacement.deleteToken);
    assert.equal(removed.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("wizard validation rejects empty completion, malformed names, mismatched passwords and missing recovery acknowledgements", () => {
  const validate = loadRendererHelper("vaultValidation.ts").validateVault;
  const draft = {
    type: "separate",
    name: "",
    capacity: "1.5",
    primary: "",
    primaryConfirm: "",
    hidden: "",
    hiddenConfirm: "",
    recovery: false,
    separation: false,
  };
  assert.equal(Object.keys(validate(draft, 2)).length, 2);
  assert.ok(validate(draft, 3).primaryConfirm);
  Object.assign(draft, {
    name: "Valid Vault",
    capacity: "1",
    primary: "Long primary password",
    primaryConfirm: "Long primary password",
    hidden: "Other long password",
    hiddenConfirm: "Other long password",
    recovery: true,
    separation: true,
  });
  assert.equal(Object.keys(validate(draft, 2)).length, 0);
  assert.equal(Object.keys(validate(draft, 3)).length, 0);
  draft.hidden = draft.primary;
  assert.ok(validate(draft, 3).hidden);
});

test("new vault passwords need 12 characters; empty, null-containing and mismatched credentials are rejected", () => {
  const { validateVault } = loadRendererHelper("vaultValidation.ts");
  const standard = {
    type: "standard", name: "Password fixture", capacity: "1",
    primary: "Twelve chars", primaryConfirm: "Twelve chars", hidden: "", hiddenConfirm: "",
    recovery: true, separation: false,
  };
  assert.equal(Object.keys(validateVault(standard, 3)).length, 0);
  assert.equal(Object.keys(validateVault({ ...standard, primary: "🔐".repeat(12), primaryConfirm: "🔐".repeat(12) }, 3)).length, 0);
  // Characters, not UTF-16 units: six emoji are 12 units but only 6 characters.
  assert.match(validateVault({ ...standard, primary: "🔐".repeat(6), primaryConfirm: "🔐".repeat(6) }, 3).primary, /at least 12 characters/);
  assert.match(validateVault({ ...standard, primary: "Eleven char", primaryConfirm: "Eleven char" }, 3).primary, /at least 12 characters/);
  const separate = {
    ...standard, type: "separate", hidden: "ب".repeat(12), hiddenConfirm: "ب".repeat(12), separation: true,
  };
  assert.equal(Object.keys(validateVault(separate, 3)).length, 0);
  assert.match(validateVault({ ...separate, hidden: "ب".repeat(11), hiddenConfirm: "ب".repeat(11) }, 3).hidden, /at least 12 characters/);
  assert.ok(validateVault({ ...standard, primary: "", primaryConfirm: "" }, 3).primary);
  assert.ok(validateVault({ ...standard, primary: "a\0b", primaryConfirm: "a\0b" }, 3).primary);
  assert.ok(validateVault({ ...standard, primaryConfirm: "b" }, 3).primaryConfirm);
  assert.ok(validateVault({ ...separate, hidden: "", hiddenConfirm: "" }, 3).hidden);
  assert.ok(validateVault({ ...separate, hidden: "a\0b", hiddenConfirm: "a\0b" }, 3).hidden);
  assert.ok(validateVault({ ...separate, hidden: "a", hiddenConfirm: "a" }, 3).hidden);
  assert.ok(validateVault({ ...separate, hiddenConfirm: "c" }, 3).hiddenConfirm);
  assert.ok(validateVault({ ...standard, recovery: false }, 3).recovery);
  assert.ok(validateVault({ ...separate, separation: false }, 3).separation);
});

test("offline password strength advice distinguishes obvious weak patterns without becoming an acceptance rule", () => {
  const { passwordStrength } = loadRendererHelper("password-strength.ts");
  const { validateVault } = loadRendererHelper("vaultValidation.ts");
  assert.deepEqual({ ...passwordStrength("") }, { level: "empty", label: "Not rated", score: 0 });
  for (const value of ["a", "password", "P@ssword123!", "Ab12".repeat(6), "9876543210", "aaaaaaaaaaaaaaaaaaaa"]) {
    const rating = passwordStrength(value);
    assert.equal(rating.level, "weak");
    assert.equal(rating.label, "Weak");
    assert.equal(rating.score, 1);
  }
  assert.deepEqual({ ...passwordStrength("Maple7!Bird") }, { level: "fair", label: "Fair", score: 2 });
  assert.deepEqual({ ...passwordStrength("violet harbor lantern meadow") }, { level: "strong", label: "Strong", score: 3 });
  // Only length is a rule; a Weak rating on a 12+ character password stays advice.
  const weak = "aaaaaaaaaaaaaaaaaaaa";
  assert.equal(Object.keys(validateVault({
    type: "standard", name: "Advisory fixture", capacity: "1",
    primary: weak, primaryConfirm: weak, hidden: "", hiddenConfirm: "",
    recovery: true, separation: false,
  }, 3)).length, 0, "a Weak rating must not block a vault password of 12+ characters");
});
