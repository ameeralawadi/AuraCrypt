// Builds installer/out/app: AuraCrypt.exe with the app, the native engine, the user guide and the license.
// Run `npm run build` and `npm run build:backend` first; this script only assembles their outputs.
const fs = require("node:fs");
const path = require("node:path");
const { packager } = require("@electron/packager");
const { flipFuses, FuseV1Options, FuseVersion } = require("@electron/fuses");

const root = path.resolve(__dirname, "..");
const engine = path.resolve(root, "../engine/build-vault/Release/USB_Encryptor.exe");
const out = path.join(__dirname, "out");
const target = path.join(out, "app");
// The main process loads only these files at runtime; the renderer is the bundled dist folder.
const runtimeFiles = new Set(["main.cjs", "main", "main/window.cjs", "main/backend.cjs", "main/vault-ipc.cjs", "main/file-ipc.cjs", "main/key-ipc.cjs", "preload.cjs", "file-service.cjs", "key-service.cjs", "vault-library.cjs", "update-service.cjs",
  "file-identity.cjs", "assistant-service.cjs", "assistant-guidebook.json", "assistant-safety.cjs", "assistant-knowledge.cjs", "assistant-knowledge.json", "assistant-conversation.cjs", "assistant-conversation.json", "assistant-model.cjs", "assistant-worker.cjs",
  "assistant-model", "assistant-model/manifest.json", "assistant-model/intent-model.bin", "assistant-model/tokenizer.json", "assistant-model/NOTICE.txt", "assistant-model/LICENSE-Apache-2.0.txt", "package.json", "LICENSE"]);

function keep(file) {
  if (!file) return true;
  const relative = file.replace(/^\//, "");
  if (relative === "dist" || relative.startsWith("dist/")) return true;
  if (relative === "public" || relative === "public/auracrypt-windows.ico") return true;
  return runtimeFiles.has(relative);
}

async function main() {
  for (const required of [path.join(root, "dist", "index.html"), engine, path.join(root, "LICENSE"), path.join(root, "assistant-model", "intent-model.bin")])
    if (!fs.existsSync(required)) throw new Error(`Missing ${required}. Run npm run build and npm run build:backend first.`);
  const { version } = require(path.join(root, "package.json"));
  fs.rmSync(target, { recursive: true, force: true });
  const [built] = await packager({
    dir: root,
    out,
    name: "AuraCrypt",
    executableName: "AuraCrypt",
    platform: "win32",
    arch: "x64",
    icon: path.join(root, "public", "auracrypt-windows.ico"),
    appVersion: version,
    appCopyright: "AuraCrypt is free software under the GNU GPL v3 or later",
    asar: true,
    prune: false, // the renderer is pre-bundled; the main process needs no node_modules
    overwrite: true,
    ignore: (file) => !keep(file),
    extraResource: [engine],
    // Vault passwords pass through Electron: accept its download only if it matches the official checksums from the npm package.
    download: { checksums: require("electron/checksums.json") },
    win32metadata: { CompanyName: "AuraCrypt", FileDescription: "AuraCrypt", ProductName: "AuraCrypt", InternalName: "AuraCrypt", OriginalFilename: "AuraCrypt.exe" },
  });
  fs.renameSync(built, target);
  // Vault passwords pass through this program: no running it as plain Node, no debugger switches, and only the app.asar it was built with.
  await flipFuses(path.join(target, "AuraCrypt.exe"), {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  // The interface is English only; Chromium falls back to en-US, so the other 50 MB of locale packs are dead weight.
  for (const locale of fs.readdirSync(path.join(target, "locales")))
    if (locale !== "en-US.pak") fs.rmSync(path.join(target, "locales", locale));
  // main.cjs opens resources/docs/help.html in installed builds.
  fs.mkdirSync(path.join(target, "resources", "docs"), { recursive: true });
  fs.copyFileSync(path.join(root, "docs", "help.html"), path.join(target, "resources", "docs", "help.html"));
  // The guide uses the app's Geist typeface; the font licence travels with it.
  for (const font of ["Geist-Regular.woff2", "Geist-Medium.woff2", "Geist-SemiBold.woff2"])
    fs.copyFileSync(path.join(root, "public", "fonts", font), path.join(target, "resources", "docs", font));
  fs.copyFileSync(path.join(root, "public", "fonts", "Geist-OFL.txt"), path.join(target, "resources", "docs", "Geist-OFL.txt"));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(target, "LICENSE.AuraCrypt.txt"));
  // The assistant model is a modified Apache-2.0 work: its licence and notice must be readable outside app.asar.
  fs.copyFileSync(path.join(root, "assistant-model", "LICENSE-Apache-2.0.txt"), path.join(target, "LICENSE.assistant-model.txt"));
  fs.copyFileSync(path.join(root, "assistant-model", "NOTICE.txt"), path.join(target, "NOTICE.assistant-model.txt"));
  console.log(`Packaged AuraCrypt ${version} to ${target}`);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
