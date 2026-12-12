// The engine reads the selected file without changing it and creates one new file
// beside it. Nothing is staged in a temporary folder, so no extra plaintext copies exist.
const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { validIdentity, matchesStat } = require("./file-identity.cjs");
async function hash(file) {
  const digest = crypto.createHash("sha256");
  for await (const part of createReadStream(file)) digest.update(part);
  return digest.digest("hex");
}
function worker(backend, args, pin, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(backend, args, {
      env: env || process.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let error = "", report = "";
    // Decode across chunk boundaries, so a character split between chunks is not corrupted.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      if (report.length < 262144) report += data; // room for a long output path
    });
    child.stderr.on("data", (data) => {
      if (error.length < 4096) error += data;
    });
    child.once("error", reject);
    child.stdin.on("error", () => {});
    child.once("close", (code) =>
      code === 0
        ? resolve(report)
        : reject(
            new Error(
              error.trim().replace(/^Error processing .*?: /gm, "") ||
                (args[0] === "--shred-job-v2"
                  ? "Shredding stopped unexpectedly. The file may have been modified or removed; its outcome is unknown."
                  : "The file operation failed. Your selected original was retained."),
            ),
          ),
    );
    child.stdin.end((pin || "") + "\n");
  });
}
async function runFileOperation(options) {
  const { action, backendPath, pin = "", passes = 7, env } = options;
  const { keepOriginals = true, recycleOriginal } = options;
  if (!["encrypt", "decrypt", "shredding"].includes(action))
    throw new Error("Choose a valid file operation.");
  if (typeof pin !== "string" || !/^\d{0,8}$/.test(pin))
    throw new Error(
      "Enter a numeric PIN of up to 8 digits, or leave it blank.",
    );
  const source = path.resolve(options.path);
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new Error(
      "Select a regular file. Folders and links are not supported.",
    );
  if (action === "shredding") {
    if (![3, 7].includes(passes))
      throw new Error("Choose 3 or 7 overwrite passes.");
    if (!validIdentity(options.approvedIdentity))
      throw new Error("Select the files again before shredding. Their approved identity is missing.");
    const { dev, ino, size, mtimeFiletime } = options.approvedIdentity;
    await worker(backendPath,
      ["--shred-job-v2", source, String(passes), dev, ino, size, mtimeFiletime], "", env);
    return { output: "", message: `Removed with ${passes} overwrite passes.` };
  }
  if (typeof keepOriginals !== "boolean")
    throw new Error("Choose whether to keep the original files.");
  let approvedIdentity;
  if (!keepOriginals) {
    if (typeof recycleOriginal !== "function")
      throw new Error("Recycle Bin support is required before removing originals.");
    if (!validIdentity(options.approvedIdentity))
      throw new Error("Select the files again before removing originals. Their approved identity is missing.");
    approvedIdentity = { ...options.approvedIdentity };
    if (!matchesStat(approvedIdentity, await fs.lstat(source, { bigint: true })))
      throw new Error("The selected file changed. Select it again before removing originals.");
  }
  const encrypted = /\.(auracrypt|usbcrypt)$/i.test(source);
  if (action === "encrypt" && encrypted)
    throw new Error("This file already has an encrypted extension.");
  if (action === "decrypt" && !encrypted)
    throw new Error("Select an .AuraCrypt file.");
  const folder = path.dirname(source);
  const before = await hash(source);
  const report = await worker(backendPath, ["--file-job-v2", action, source, folder], pin, env);
  const lines = report.split("\n").map((line) => line.replace(/\r$/, ""));
  const output = lines.find((line) => line.startsWith("output "))?.slice(7);
  if (!output || path.dirname(output) !== folder)
    throw new Error("The engine did not report its output. Your original was retained. Check its folder for a new file.");
  try {
    const created = await fs.lstat(output);
    if (!created.isFile() || created.isSymbolicLink())
      throw new Error("The engine did not produce a complete file. Your original was retained.");
    if (action === "encrypt") {
      // Decrypts the new copy in memory and compares hashes; no plaintext is written.
      const verified = /^sha256 ([0-9a-f]{64})$/m.exec(
        await worker(backendPath, ["--file-job-v2", "verify", output], pin, env));
      if (verified?.[1] !== before)
        throw new Error("Encrypted copy verification failed. Your original was retained.");
    }
    if (keepOriginals && (await hash(source)) !== before)
      throw new Error("The selected file changed during processing. Run the action again.");
  } catch (error) {
    // The engine created this file without replacing anything, so removing it cannot touch the user's files.
    await fs.unlink(output).catch(() => {});
    throw error;
  }
  const result = {
    output,
    message: `${action === "encrypt" ? "Encrypted copy" : "Recovered copy"} saved: ${path.basename(output)}`,
    originalDisposition: "retained",
  };
  if (action === "decrypt" && lines.includes("legacy-format"))
    result.warning = "This file uses an older AuraCrypt format that can't detect missing or reordered parts. Check the recovered file, then encrypt it again to use the current format.";
  if (keepOriginals) return result;
  try {
    // Check the reviewed object around the content read, then immediately
    // before the OS path-based operation. shell.trashItem cannot atomically
    // bind its path to this identity; it must never fall back to deletion.
    const current = await fs.lstat(source, { bigint: true });
    if (!current.isFile() || current.isSymbolicLink() ||
        !matchesStat(approvedIdentity, current) || (await hash(source)) !== before ||
        !matchesStat(approvedIdentity, await fs.lstat(source, { bigint: true })))
      throw new Error("The selected original changed during processing.");
  } catch {
    return {
      ...result,
      originalDisposition: "retained-warning",
      warning: [result.warning, "The verified output was saved, but the original changed or could not be checked. It was not sent to the Recycle Bin."].filter(Boolean).join(" "),
    };
  }
  try {
    await recycleOriginal(source);
    return { ...result, originalDisposition: "recycled" };
  } catch {
    return {
      ...result,
      originalDisposition: "retained-warning",
      warning: [result.warning, "The verified output was saved, but moving the original to the Recycle Bin could not be confirmed. Check the original location and the Recycle Bin."].filter(Boolean).join(" "),
    };
  }
}
module.exports = { runFileOperation };
