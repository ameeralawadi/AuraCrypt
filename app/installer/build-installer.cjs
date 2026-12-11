// Builds installer/out/setup/AuraCrypt-Setup-<version>.exe from scratch: renderer, engine, packaged app, MSI, setup window, bundle.
// Without --release the installer is for testing only and is not signed. With it, everything must be committed and the
// release key's passphrase is asked for first.
// Needs the .NET 8 SDK (per-user install in %LOCALAPPDATA%\Microsoft\dotnet is found automatically) and Visual Studio C++ for the engine.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { loadReleaseKey, requireCommitted, sign } = require("./update-signing.cjs");

const root = path.resolve(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
const userDotnet = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "dotnet", "dotnet.exe");
const dotnet = fs.existsSync(userDotnet) ? userDotnet : "dotnet";
const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" };
if (dotnet === userDotnet) env.DOTNET_ROOT = path.dirname(userDotnet);

function run(label, command, args, cwd = root) {
  console.log(`\n== ${label}`);
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit", shell: command === "npm" });
  if (result.status !== 0) { console.error(`${label} failed.`); process.exit(result.status || 1); }
}

async function main() {
  const release = process.argv.includes("--release");
  if (release) requireCommitted([root, path.resolve(root, "../engine")]);
  const privateKey = release ? await loadReleaseKey() : null;

  run("Renderer", "npm", ["run", "build"]);
  run("Encryption engine", "npm", ["run", "build:backend"]);
  run("Package app", process.execPath, [path.join(__dirname, "package-app.cjs")]);
  const out = path.join(__dirname, "out");
  run("App MSI", dotnet, ["build", "-c", "Release", `-p:Version=${version}`, "-o", path.join(out, "msi")], path.join(__dirname, "AuraCrypt.Package"));
  run("Setup window", dotnet, ["build", "-c", "Release", "-o", path.join(out, "setupui")], path.join(__dirname, "AuraCrypt.SetupUI"));
  run("Setup bundle", dotnet, ["build", "-c", "Release", `-p:Version=${version}`, "-o", path.join(out, "setup")], path.join(__dirname, "AuraCrypt.Bundle"));
  const exe = path.join(out, "setup", `AuraCrypt-Setup-${version}.exe`);
  fs.rmSync(path.join(out, "setup", "update.json"), { force: true }); // never leave one that belongs to an older installer
  console.log(`\nInstaller ready: ${exe}`);
  if (!release) {
    console.log("Not signed: this is a test build. Installed copies will refuse it as an update. Add --release to make a release.");
    return;
  }
  console.log(`Signed: ${await sign(exe, { version, privateKey })}\nPublish both files in a GitHub release with the tag v${version}.`);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
