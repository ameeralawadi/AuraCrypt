// File jobs use private staging copies. Selected originals are never passed to
// the legacy engine, which removes its input after a successful operation.
const fs = require("node:fs/promises");
const { createReadStream, constants } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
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
    child.stdout.on("data", (data) => {
      if (report.length < 4096) report += data.toString("utf8");
    });
    child.stderr.on("data", (data) => {
      if (error.length < 4096) error += data.toString("utf8");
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
async function publish(source, folder, name) {
  const parsed = path.parse(name);
  for (let index = 0; index < 10000; index++) {
    const target = path.join(
      folder,
      index ? `${parsed.name} (decrypted ${index})${parsed.ext}` : name,
    );
    try {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error("Choose a folder with fewer duplicate file names.");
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
  const temporaryRoot = path.resolve(options.temporaryRoot || os.tmpdir());
  await fs.mkdir(temporaryRoot, { recursive: true });
  const stage = await fs.mkdtemp(path.join(temporaryRoot, "auracrypt-job-"));
  let completedResult, operationError;
  const complete = (result) => {
    completedResult = result;
    return result;
  };
  try {
    const inputDir = path.join(stage, "input");
    await fs.mkdir(inputDir);
    const input = path.join(inputDir, path.basename(source));
    await fs.copyFile(source, input, constants.COPYFILE_EXCL);
    const before = await hash(input);
    const report = await worker(backendPath, ["--file-job", action, input], pin, env);
    const outputs = (await fs.readdir(inputDir)).filter(
      (name) => name !== path.basename(input),
    );
    if (outputs.length !== 1)
      throw new Error(
        "The engine did not produce a complete file. Your original was retained.",
      );
    const output = path.join(inputDir, outputs[0]);
    if (action === "encrypt") {
      const verifyDir = path.join(stage, "verify");
      await fs.mkdir(verifyDir);
      const verificationCopy = path.join(verifyDir, outputs[0]);
      await fs.copyFile(output, verificationCopy);
      await worker(
        backendPath,
        ["--file-job", "decrypt", verificationCopy],
        pin,
        env,
      );
      const recovered = path.join(verifyDir, path.basename(source));
      if ((await hash(recovered)) !== before)
        throw new Error(
          "Encrypted copy verification failed. Your original was retained.",
        );
    }
    if (keepOriginals && (await hash(source)) !== before)
      throw new Error(
        "The selected file changed during processing. Run the action again.",
      );
    const outputHash = await hash(output);
    const destination = await publish(output, path.dirname(source), outputs[0]);
    if ((await hash(destination)) !== outputHash) {
      // publish() created this file exclusively, so removing it cannot touch anything of the user's.
      await fs.unlink(destination).catch(() => {});
      throw new Error("The published copy could not be verified. Your selected original was retained.");
    }
    const result = {
      output: destination,
      message: `${action === "encrypt" ? "Encrypted copy" : "Recovered copy"} saved: ${path.basename(destination)}`,
      originalDisposition: "retained",
    };
    if (action === "decrypt" && /^legacy-format$/m.test(report))
      result.warning = "This file uses an older AuraCrypt format that can't detect missing or reordered parts. Check the recovered file, then encrypt it again to use the current format.";
    if (keepOriginals) return complete(result);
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
      return complete({
        ...result,
        originalDisposition: "retained-warning",
        warning: [result.warning, "The verified output was saved, but the original changed or could not be checked. It was not sent to the Recycle Bin."].filter(Boolean).join(" "),
      });
    }
    try {
      await recycleOriginal(source);
      return complete({ ...result, originalDisposition: "recycled" });
    } catch {
      return complete({
        ...result,
        originalDisposition: "retained-warning",
        warning: [result.warning, "The verified output was saved, but moving the original to the Recycle Bin could not be confirmed. Check the original location and the Recycle Bin."].filter(Boolean).join(" "),
      });
    }
  } catch (error) {
    operationError = error instanceof Error ? error : new Error(String(error));
    throw operationError;
  } finally {
    // Only remove the exact directory created above, under the requested root.
    if (
      path.dirname(stage) === temporaryRoot &&
      path.basename(stage).startsWith("auracrypt-job-")
    ) {
      try {
        await fs.rm(stage, { recursive: true, force: true });
      } catch {
        const warning = `The temporary staging folder could not be removed and may contain sensitive plaintext: ${stage}. Remove it when it is no longer in use.`;
        if (completedResult)
          completedResult.warning = [completedResult.warning, warning].filter(Boolean).join(" ");
        else if (operationError)
          operationError.message += ` ${warning}`;
        else throw new Error(warning);
      }
    }
  }
}
module.exports = { runFileOperation };
