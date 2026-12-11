const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { spawn } = require("node:child_process");
const scrypt = promisify(crypto.scrypt);
// The 76-byte key record crosses the worker's pipes as hex, held only in Buffers (zeroed after use),
// never in a temporary file or a JavaScript string, which cannot be wiped.
const HEX_DIGITS = Buffer.from("0123456789abcdef");
function toHex(bytes) {
  const hex = Buffer.alloc(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) { hex[2 * i] = HEX_DIGITS[bytes[i] >> 4]; hex[2 * i + 1] = HEX_DIGITS[bytes[i] & 15]; }
  return hex;
}
function fromHexRecord(text) {
  const digit = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1);
  let end = text.length;
  while (end && (text[end - 1] === 10 || text[end - 1] === 13)) end--;
  if (end !== 152) return null;
  const record = Buffer.alloc(76);
  for (let i = 0; i < 76; i++) {
    const high = digit(text[2 * i]), low = digit(text[2 * i + 1]);
    if (high < 0 || low < 0) { record.fill(0); return null; }
    record[i] = high * 16 + low;
  }
  return record;
}
// The PIN, and for import the key record, go over stdin. With raw=true the output is returned as a Buffer.
function keyWorker(backend, args, pin = "", env = process.env, input = null, raw = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(backend, ["--key-job", ...args], {
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks = [];
    let size = 0,
      error = "";
    child.stdout.on("data", (part) => {
      if (size < 65536) { chunks.push(part); size += part.length; } else part.fill(0);
    });
    child.stderr.on("data", (part) => {
      if (error.length < 4096) error += part.toString();
    });
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.once("close", (code) => {
      const output = Buffer.concat(chunks);
      for (const chunk of chunks) chunk.fill(0);
      if (code !== 0) {
        output.fill(0);
        reject(Error(error.trim() || "Could not verify the file key. Check the original desktop PIN."));
      } else if (raw) resolve(output);
      else { const text = output.toString("utf8").trim(); output.fill(0); resolve(text); }
    });
    if (!input) { child.stdin.end(pin + "\n"); return; }
    const message = Buffer.concat([Buffer.from(pin + "\n"), input, Buffer.from("\n")]);
    child.stdin.end(message, () => message.fill(0)); // zeroed only once it has been written
  });
}
// The backup password arrives as UTF-8 bytes the caller zeroes; scrypt gives the same key as for the text.
// 4,096 bytes holds 1,024 characters of any script.
function checkPassword(password) {
  if (!(password instanceof Uint8Array) || password.length === 0 || password.length > 4096)
    throw Error("Enter a backup password of up to 1,024 characters.");
}
// A new backup is meant to leave this PC, where its password is the only protection (a key without a PIN
// is otherwise wrapped under a public constant). Imports keep accepting older short passwords.
function checkNewBackupPassword(password) {
  checkPassword(password);
  let length;
  try {
    length = [...new TextDecoder("utf-8", { fatal: true }).decode(password)].length;
  } catch {
    throw Error("Use a backup password of valid text.");
  }
  if (length < 12) throw Error("Use a backup password of at least 12 characters.");
}
async function exportBackup({
  backendPath,
  destination,
  password,
  pin = "",
  env,
}) {
  checkNewBackupPassword(password);
  const output = await keyWorker(backendPath, ["export"], pin, env, null, true);
  const plaintext = fromHexRecord(output);
  output.fill(0);
  if (!plaintext) throw Error("The file key could not be read for backup. No backup was written.");
  try {
    const salt = crypto.randomBytes(16),
      iv = crypto.randomBytes(12),
      key = await scrypt(password, salt, 32, {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      });
    try {
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from("AuraCrypt key backup v1"));
      const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      await fs.writeFile(
        destination,
        JSON.stringify({
          format: "AuraCrypt key backup",
          version: 1,
          salt: salt.toString("base64"),
          iv: iv.toString("base64"),
          tag: cipher.getAuthTag().toString("base64"),
          data: data.toString("base64"),
        }),
        { flag: "wx", mode: 0o600 },
      );
    } finally {
      key.fill(0);
    }
  } finally {
    plaintext.fill(0);
  }
}
async function importBackup({ backendPath, source, password, pin = "", env }) {
  checkPassword(password);
  const stat = await fs.stat(source);
  if (stat.size > 8192) throw Error("This is not a supported key backup.");
  const record = JSON.parse(await fs.readFile(source, "utf8"));
  if (record.format !== "AuraCrypt key backup" || record.version !== 1)
    throw Error("Choose an AuraCrypt key backup (.acbackup).");
  const salt = Buffer.from(record.salt || "", "base64"),
    iv = Buffer.from(record.iv || "", "base64"),
    tag = Buffer.from(record.tag || "", "base64"),
    data = Buffer.from(record.data || "", "base64");
  if (
    salt.length !== 16 ||
    iv.length !== 12 ||
    tag.length !== 16 ||
    data.length !== 76
  )
    throw Error("The key backup is incomplete or damaged.");
  const key = await scrypt(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from("AuraCrypt key backup v1"));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw Error(
      "The backup password is wrong, or the backup is damaged. Your current key was not changed.",
    );
  } finally {
    key.fill(0);
  }
  const hex = toHex(plaintext);
  try {
    await keyWorker(backendPath, ["import"], pin, env, hex);
  } finally {
    plaintext.fill(0);
    hex.fill(0);
  }
}
module.exports = { keyWorker, exportBackup, importBackup, checkPassword, checkNewBackupPassword, toHex, fromHexRecord };
