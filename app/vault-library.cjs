const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fromStat, matchesStat } = require("./file-identity.cjs");
// A crash mid-write must leave the old list, not a torn file that loads as empty: write a temporary copy, flush it, then swap it in.
function writeFileAtomic(target, data) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const handle = fs.openSync(temporary, "wx");
    try {
      fs.writeFileSync(handle, data);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, target);
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {}
    throw error;
  }
}
function createVaultLibrary({ directories, registryPath, trash }) {
  let external = [];
  try {
    external = JSON.parse(fs.readFileSync(registryPath, "utf8"));
    if (!Array.isArray(external)) external = [];
  } catch {}
  const known = new Map();
  const save = () => {
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    writeFileAtomic(registryPath, JSON.stringify(external));
  };
  function describe(candidate, mounted = {}) {
    if (
      typeof candidate !== "string" ||
      !path.isAbsolute(candidate) ||
      !candidate.toLowerCase().endsWith(".vault")
    )
      throw Error("Choose a .vault container.");
    const stat = fs.lstatSync(candidate, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 131072n)
      throw Error("Choose a complete vault file, not a folder or shortcut.");
    const fullPath = fs.realpathSync(candidate),
      active = fullPath.toLowerCase() === (mounted.path || "").toLowerCase();
    const previous = known.get(fullPath.toLowerCase());
    const item = {
      name: path.basename(fullPath, path.extname(fullPath)),
      path: fullPath,
      sizeBytes: Number(stat.size),
      createdAt: Number(stat.birthtimeMs),
      deleteToken: matchesStat(previous?.identity, stat) ? previous.deleteToken : randomUUID(),
      mounted: active,
      mountedMode: active ? mounted.mode : "",
      readOnly: active && mounted.readOnly,
      recoveryPending: active && !!mounted.recoveryPending,
      volumeSizeBytes: active ? mounted.sizeBytes : undefined,
      usedBytes: active ? mounted.usedBytes : undefined,
      fileCount: active ? mounted.fileCount : undefined,
    };
    known.set(fullPath.toLowerCase(), {
      ...item,
      identity: fromStat(stat),
    });
    return item;
  }
  function list(mounted) {
    const found = new Map();
    for (const directory of directories)
      try {
        for (const name of fs.readdirSync(directory)) {
          try {
            const item = describe(path.join(directory, name), mounted);
            found.set(item.path.toLowerCase(), item);
          } catch {}
        }
      } catch {}
    for (const file of external)
      try {
        const item = describe(file, mounted);
        found.set(item.path.toLowerCase(), item);
      } catch {}
    return [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
  }
  return {
    list,
    add(candidate, mounted) {
      const item = describe(candidate, mounted);
      if (
        !external.some((file) => file.toLowerCase() === item.path.toLowerCase())
      ) {
        external.push(item.path);
        save();
      }
      return item;
    },
    async remove(candidate, name, mounted, token) {
      const expected = known.get(String(candidate).toLowerCase());
      if (!expected || expected.name !== name)
        throw Error("Choose a listed vault and confirm its exact name.");
      if ((mounted.path || "").toLowerCase() === expected.path.toLowerCase())
        throw Error("Close the vault before deleting it.");
      if (typeof token !== "string" || token !== expected.deleteToken)
        throw Error("This container changed or its review expired. Close this review and confirm the current container again.");
      const stat = fs.lstatSync(expected.path, { bigint: true });
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        !matchesStat(expected.identity, stat)
      )
        throw Error("This container changed. Refresh the list and try again.");
      await trash(expected.path);
      external = external.filter(
        (file) => file.toLowerCase() !== expected.path.toLowerCase(),
      );
      known.delete(expected.path.toLowerCase());
      save();
    },
  };
}
module.exports = { createVaultLibrary, writeFileAtomic };
