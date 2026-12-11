// A stand-in for GitHub: serves a release signed with a throwaway key. No network, no real signing key.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sign } = require("../installer/update-signing.cjs");

function release(t, { version = "0.2.14", tag = `v${version}`, signedVersion = version } = {}) {
  const pair = crypto.generateKeyPairSync("ed25519");
  // The signing key comes second, as a backup key does.
  const publicKeys = [crypto.generateKeyPairSync("ed25519"), pair].map((keys) => keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-update-fixture-"));
  const exe = path.join(folder, "setup.exe");
  fs.writeFileSync(exe, crypto.randomBytes(300000));
  const manifest = sign(exe, { version: signedVersion, privateKey: pair.privateKey, publicKeys });
  t.after(async () => { await manifest; fs.rmSync(folder, { recursive: true, force: true }); });
  const requests = [];
  const served = { publicKeys, requests, installer: fs.readFileSync(exe), manifest: null, respond: null };
  served.fetch = async (url, options) => {
    requests.push({ url, options });
    await manifest;
    const custom = served.respond?.(url, options);
    if (custom) return custom;
    if (url.endsWith("/releases/latest")) return new Response(JSON.stringify({ tag_name: tag }));
    if (url.endsWith("/update.json")) return new Response(served.manifest ?? fs.readFileSync(path.join(folder, "update.json")));
    return new Response(served.installer);
  };
  return served;
}

async function until(condition) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("Timed out waiting for the updater.");
}

module.exports = { release, until };
