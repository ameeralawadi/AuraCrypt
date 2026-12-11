// Render the source vector with the installed Electron; no packages or app engine.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
if (process.versions.electron) {
  const { app, BrowserWindow } = require("electron");
  const profile = path.join(root, "tests", ".runs", "icon-render-profile");
  fs.mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false, width: 256, height: 256,
      useContentSize: true, transparent: true, backgroundColor: "#00000000",
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    await window.loadFile(path.join(root, "public", "auracrypt-icon.svg"));
    await window.webContents.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    // Windows can enlarge this hidden window's viewport (observed: 256×282).
    // Capture only the square SVG, never squash the surrounding viewport.
    const source = await window.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
    const capture = source.getSize();
    if (capture.width !== 256 || capture.height !== 256)
      throw Error(`Expected a square icon capture; got ${capture.width}×${capture.height}.`);
    const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
    const images = sizes.map((size) => {
      const frame = source.resize({ width: size, quality: "best" });
      const actual = frame.getSize();
      if (actual.width !== size || actual.height !== size) throw Error("Icon frame lost its aspect ratio.");
      return frame.toPNG();
    });
    const directory = Buffer.alloc(6 + 16 * images.length);
    directory.writeUInt16LE(1, 2); directory.writeUInt16LE(images.length, 4);
    let offset = directory.length;
    sizes.forEach((size, index) => {
      const entry = 6 + 16 * index;
      directory[entry] = size === 256 ? 0 : size; directory[entry + 1] = directory[entry];
      directory.writeUInt16LE(1, entry + 4); directory.writeUInt16LE(32, entry + 6);
      directory.writeUInt32LE(images[index].length, entry + 8); directory.writeUInt32LE(offset, entry + 12);
      offset += images[index].length;
    });
    fs.writeFileSync(path.join(root, "public", "auracrypt-windows.ico"), Buffer.concat([directory, ...images]));
    fs.writeFileSync(path.join(root, "public", "auracrypt.png"), source.toPNG());
    console.log(`Generated AuraCrypt PNG and ${sizes.length}-size ICO from the source SVG.`);
    window.destroy(); app.quit();
  }).catch((error) => { console.error(error); app.exit(1); });
} else {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require("electron"), [__filename], { cwd: root, env, stdio: "inherit", windowsHide: true, timeout: 30000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  for (const name of ["auracrypt-windows.ico", "auracrypt.png"])
    if (!fs.existsSync(path.join(root, "public", name))) throw Error(`Icon generation did not produce ${name}.`);
}
