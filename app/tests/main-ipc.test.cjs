const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const updateService = require("../update-service.cjs");
const os = require("node:os");
const { release, until } = require("./update-fixture.cjs");

// Main and the real vault library share disposable files. All process, key and
// destructive boundaries are mocked; no real application workers are launched.
function harness(t, { fileWorker, singleInstance = true, vaultDir, root: existingRoot, vaultFolders, updates, installed = false, extraEnv, presetUserData } = {}) {
  const runs = path.resolve(__dirname, ".runs");
  fs.mkdirSync(runs, { recursive: true });
  const root = existingRoot || fs.mkdtempSync(path.join(runs, "main-ipc-"));
  const activeVaultDir = vaultDir === undefined ? path.join(root, "vaults") : vaultDir;
  const application = path.join(root, "application"), vaults = path.join(root, "vaults");
  // appData is root, so the pinned legacy folder <appData>/quick-start is the profile main ends up using.
  const profile = path.join(root, "quick-start"), personal = path.join(root, "personal");
  for (const directory of [application, vaults, profile, personal]) fs.mkdirSync(directory, { recursive: true });
  if (vaultFolders !== undefined) fs.writeFileSync(path.join(profile, "vault-folders.json"), vaultFolders);
  const backendPath = path.join(application, installed ? "USB_Encryptor.exe" : "fixture-backend.exe");
  fs.writeFileSync(backendPath, "not executable; spawn is mocked");
  if (!existingRoot) t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function createVault(name) {
    const file = path.join(vaults, `${name}.vault`);
    fs.writeFileSync(file, Buffer.alloc(131072));
    return fs.realpathSync(file);
  }
  const vaultPath = createVault("sample"), app = new EventEmitter();
  app.disableHardwareAcceleration = () => {};
  app.isPackaged = installed;
  app.commandLine = { appendSwitch() {} };
  app.setAppUserModelId = (id) => assert.equal(id, "com.auracrypt.desktop");
  const setPaths = [];
  // Like Electron: userData defaults to <appData>/<package name> until something sets it.
  const paths = { appData: root, userData: presetUserData || path.join(root, "auracrypt") };
  app.getName = () => "auracrypt";
  app.setPath = (name, value) => { setPaths.push([name, value]); paths[name] = value; };
  app.getPath = (name) => paths[name] ?? root;
  let quitCalls = 0, killCalls = 0, exitCalls = 0;
  app.quit = () => { quitCalls++; };
  app.exit = () => { exitCalls++; };
  app.requestSingleInstanceLock = () => singleInstance;
  app.whenReady = () => ({ then(fn) { fn(); } });
  const ipcMain = new EventEmitter(), handles = new Map();
  ipcMain.handle = (channel, handler) => handles.set(channel, handler);
  const delivered = [], messages = new EventEmitter();
  function receive(channel, raw) {
    if (channel !== "backend-message") return;
    const message = JSON.parse(raw);
    delivered.push(message);
    messages.emit("message", message);
  }
  const webContents = { send: receive, mainFrame: {}, executeJavaScript: async () => JSON.stringify({ theme: "light" }) };
  let window, menu, tray;
  const nativeTheme = { themeSource: "system", get shouldUseDarkColors() { return this.themeSource === "dark"; } };
  class Window extends EventEmitter {
    constructor() { super(); this.webContents = webContents; window = this; }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    isVisible() { return this.visible; }
    visible = true;
    hide() { this.visible = false; }
    show() { this.visible = true; }
    focus() {}
    close() { let held = false; this.emit("close", { preventDefault() { held = true; } }); if (!held) this.closed = true; }
    loadFile() {}
  }
  class TrayMock extends EventEmitter { constructor() { super(); tray = this; } setToolTip() {} popUpContextMenu(opened) { menu = opened; } }
  const backend = new EventEmitter();
  backend.stdout = new PassThrough(); backend.stderr = new PassThrough();
  backend.kill = () => { killCalls++; };
  const setups = [], opened = [];
  let relaunches = 0;
  app.relaunch = () => { relaunches++; };
  if (updates) app.getVersion = () => updates.version;
  const commands = [], workerCalls = [], trashCalls = [], dialogCalls = [];
  let folderPick;
  const dialog = {
    async showOpenDialog(_window, options) {
      dialogCalls.push(options);
      if (options?.properties?.includes("openDirectory"))
        return folderPick === undefined
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [folderPick] };
      return { canceled: true, filePaths: [] };
    },
  };
  // Like a real pipe, read each chunk as it is written: main zeroes password buffers once the write completes.
  backend.stdin = new Writable({ write(chunk, _encoding, done) { commands.push(chunk.toString("utf8").trimEnd()); done(); } });
  let launch, statGate;
  const timers = new Map();
  const mainFs = { ...fs, promises: { ...fs.promises, async lstat(file, options) {
    if (statGate && file === statGate.file) {
      const gate = statGate; statGate = undefined; gate.enter(); await gate.pending;
    }
    return fs.promises.lstat(file, options);
  } } };
  const imports = {
    "./assistant-service.cjs": { createAssistantClient: () => ({
      status: async () => ({ ready: true }),
      ask: async payload => ({ answer: "Approved fixture guidance", guideIds: ["general_help"], question: payload.question }),
      cancel: () => true,
    }) },
    "./file-service.cjs": { async runFileOperation(options) {
      workerCalls.push(options);
      if (fileWorker) return fileWorker(options);
      return { output: "", message: "Disposable worker boundary accepted." };
    } },
    "./key-service.cjs": {
      async keyWorker() { return JSON.stringify({ exists: true, pinEnabled: false }); },
      async exportBackup() { throw Error("Outside this harness"); },
      async importBackup() { throw Error("Outside this harness"); },
    },
    "./update-service.cjs": { ...updateService, createUpdater: (options) =>
      updateService.createUpdater({ ...options, pollMs: 5, ...(updates ? { fetch: updates.fetch, publicKeys: updates.publicKeys } : {}) }) },
    electron: { app, BrowserWindow: Window, Tray: TrayMock, ipcMain, dialog,
      nativeTheme,
      Menu: { setApplicationMenu() {}, buildFromTemplate: (items) => Object.assign(new EventEmitter(), { items }) }, shell: {
      openPath: async () => "",
      openExternal: async (url) => { opened.push(url); },
      async trashItem(file) { trashCalls.push(file); fs.renameSync(file, file + ".trashed"); },
    } },
    fs: mainFs,
    child_process: { spawn(file, args) {
      if (args.includes("-update")) {
        const setup = Object.assign(new EventEmitter(), { unref() {} });
        setups.push({ file, args: [...args], setup });
        return setup;
      }
      assert.equal(file, backendPath);
      assert.deepEqual(Array.from(args), ["--vault-only"]);
      launch = { file, args }; return backend;
    } },
  };
  const env = { ...process.env, USERPROFILE: root,
    AURACRYPT_FILE_KEY_DIR: path.join(root, "unused-key-store"), AURACRYPT_BACKEND: backendPath, ...extraEnv };
  if (activeVaultDir) env.AURACRYPT_VAULT_DIR = activeVaultDir;
  else delete env.AURACRYPT_VAULT_DIR;
  const context = vm.createContext({
    process: { ...process, env, resourcesPath: application },
    console: { log() {}, error() {} },
    setTimeout(callback, delay) {
      const id = {}; timers.set(id, { callback, delay }); return id;
    },
    clearTimeout(id) { timers.delete(id); }, Buffer, Uint8Array, TextDecoder,
  });
  // main.cjs and its ./main/*.cjs modules run in one mocked context; other local modules are the real ones.
  const repo = path.resolve(__dirname, ".."), loaded = new Map();
  function load(relative) {
    if (loaded.has(relative)) return loaded.get(relative).exports;
    const module = { exports: {} };
    loaded.set(relative, module);
    const wrapper = vm.runInContext(`(function (exports, require, module, __dirname) {${fs.readFileSync(path.join(repo, relative), "utf8")}\n})`, context);
    const directory = path.dirname(relative);
    wrapper(module.exports, (name) => {
      const local = name.startsWith(".") ? "./" + path.posix.join(directory, name) : name;
      if (Object.hasOwn(imports, local)) return imports[local];
      if (local.startsWith("./main/")) return load(local.slice(2));
      return require(name.startsWith(".") ? path.join(repo, local) : name);
    }, module, path.join(application, directory));
    return module.exports;
  }
  load("main.cjs");
  const event = { sender: webContents, reply: receive };
  return {
    app, backend, ipcMain, delivered, event, commands, workerCalls, trashCalls, vaultPath, createVault,
    root, profile, vaults, dialogCalls, setups, opened, env, setPaths,
    get relaunches() { return relaunches; },
    pickFolder(value) { folderPick = value; },
    createFile(name, contents = "disposable test content") {
      const file = path.join(personal, name); fs.writeFileSync(file, contents); return fs.realpathSync(file);
    },
    list() {
      ipcMain.emit("vault-list", event);
      return delivered.findLast((message) => message.action === "vault_list").vaults;
    },
    invoke: (channel, args, sender = webContents, senderFrame = webContents.mainFrame) => {
      // A real drop always reaches main through the preload first; mirror that for files-add.
      if (channel === "files-add") ipcMain.emit("files-dropped", { sender, senderFrame }, args);
      return handles.get(channel)({ sender, senderFrame }, args);
    },
    invokeWithoutDrop: (channel, args) => handles.get(channel)({ sender: webContents, senderFrame: webContents.mainFrame }, args),
    deferNextStat(file) {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; });
      const pending = new Promise((resolve) => { release = resolve; });
      statGate = { file, enter, pending }; return { entered, release };
    },
    fileDone() { return new Promise((resolve) => {
      const receiveDone = (message) => {
        if (message.action !== "file_job_done") return;
        messages.off("message", receiveDone); resolve(message);
      };
      messages.on("message", receiveDone);
    }); },
    get launch() { return launch; },
    get quitCalls() { return quitCalls; },
    get killCalls() { return killCalls; },
    get exitCalls() { return exitCalls; },
    get window() { return window; },
    nativeTheme,
    async openTrayMenu() { tray.emit("right-click"); await new Promise(setImmediate); return menu; },
    trayAction(label) { menu.items.find((item) => item.label === label).click(); },
    fireShutdownTimeout() {
      const [id, timer] = [...timers].find(([, timer]) => timer.delay === 15000) || [];
      assert.ok(timer, "main must register its bounded shutdown acknowledgement wait");
      timers.delete(id); timer.callback();
    },
  };
}

test("installed builds drop developer overrides however their names are capitalised", (t) => {
  const overrides = (h) => Object.keys(h.env).filter((name) => /^auracrypt_/i.test(name));
  const extraEnv = { AuraCrypt_File_Key_Dir: "C:\\elsewhere", auracrypt_debug: "1" };
  assert.deepEqual(overrides(harness(t, { installed: true, extraEnv })), []);
  assert.ok(overrides(harness(t, { extraEnv })).includes("auracrypt_debug"), "development builds keep them");
});

test("userData stays pinned to the legacy quick-start folder", (t) => {
  const h = harness(t);
  assert.deepEqual(h.setPaths, [["userData", h.profile]]);
  assert.equal(h.app.getPath("userData"), h.profile);
});

test("a userData folder chosen before main loads is kept", (t) => {
  const runs = path.resolve(__dirname, ".runs");
  fs.mkdirSync(runs, { recursive: true });
  const preset = fs.mkdtempSync(path.join(runs, "preset-profile-"));
  t.after(() => fs.rmSync(preset, { recursive: true, force: true }));
  const h = harness(t, { presetUserData: preset });
  assert.deepEqual(h.setPaths, []);
  assert.equal(h.app.getPath("userData"), preset);
});

test("backend messages survive split UTF-8 JSON frames", (t) => {
  const h = harness(t);
  const raw = Buffer.from(JSON.stringify({ action: "vault_progress", success: true, message: "مرحبا" }) + "\n");
  h.backend.stdout.write(raw.subarray(0, 17));
  h.backend.stdout.write(raw.subarray(17, raw.length - 3));
  h.backend.stdout.write(raw.subarray(raw.length - 3));
  assert.equal(h.delivered.at(-1).message, "مرحبا");
});

test('assistant IPC accepts only the main window main frame', async (t) => {
  const h = harness(t);
  assert.equal((await h.invoke('assistant-status')).ready, true);
  assert.equal((await h.invoke('assistant-ask', { question: 'How do I encrypt?' })).answer, 'Approved fixture guidance');
  assert.equal(await h.invoke('assistant-cancel'), true);
  for (const channel of ['assistant-status', 'assistant-ask', 'assistant-cancel']) {
    assert.throws(() => h.invoke(channel, { question: 'fixture' }, {}, {}), /main AuraCrypt window/);
    assert.throws(() => h.invoke(channel, { question: 'fixture' }, h.event.sender, {}), /main AuraCrypt window/);
    assert.throws(() => h.invoke(channel, { question: 'fixture' }, h.event.sender, null), /main AuraCrypt window/);
  }
});

test("a listed fixture sends an actual mount request and remains closed after authentication failure", (t) => {
  const h = harness(t), initial = h.list();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].path, h.vaultPath);
  assert.equal(initial[0].mounted, false);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.ipcMain.emit("vault-mount", h.event, { path: h.vaultPath, password: Buffer.from("invalid fixture password"), mode: "primary" });
  const mounts = h.commands.filter((command) => command.startsWith("mount_vault_v2|"));
  assert.equal(mounts.length, 1);
  assert.equal(decodeURIComponent(mounts[0].split("|")[1]), h.vaultPath);
  h.backend.stdout.write('{"action":"vault_mounted","success":false,"mountedPath":"","mountedMode":"","message":"Wrong password"}\n');
  const final = h.list();
  assert.equal(final.length, 1); assert.equal(final[0].path, h.vaultPath);
  assert.equal(final[0].mounted, false); assert.equal(final[0].mountedMode, "");
  assert.ok(h.delivered.some((message) => message.action === "vault_mounted" && message.message === "Wrong password"));
});

test("a rejected replacement mount preserves the prior volume reported by the backend", (t) => {
  const h = harness(t), replacement = h.createVault("replacement");
  h.backend.stdout.write('{"status":"ready"}\n');
  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary", sizeBytes: 1000, usedBytes: 80, fileCount: 1 }) + "\n");
  assert.equal(h.list().find((vault) => vault.path === h.vaultPath).mounted, true);
  h.ipcMain.emit("vault-mount", h.event, { path: replacement, password: Buffer.from("invalid fixture password"), mode: "auto" });
  assert.equal(h.commands.filter((command) => command.startsWith("mount_vault_v2|")).length, 1);
  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: false, mountedPath: h.vaultPath, mountedMode: "primary", message: "Wrong password" }) + "\n");
  const final = h.list();
  assert.equal(final.length, 2);
  assert.equal(final.find((vault) => vault.path === h.vaultPath).mounted, true);
  assert.equal(final.find((vault) => vault.path === replacement).mounted, false);
});

test("vault engine starts directly without requiring gdb", (t) => {
  const h = harness(t);
  assert.ok(h.launch.file.endsWith("fixture-backend.exe"));
  assert.deepEqual(Array.from(h.launch.args), ["--vault-only"]);
});

test("file jobs reject unselected paths, invalid methods and requests from other windows", async (t) => {
  const h = harness(t), file = h.createFile("unselected.txt");
  await assert.rejects(h.invoke("files-run", { action: "encrypt", paths: [file], pin: "" }), /Select the files again/);
  await assert.rejects(h.invoke("files-run", { action: "shredding", paths: [file], pin: "", passes: 1, confirmed: true }), /3 or 7/);
  await assert.rejects(h.invoke("files-run", { action: "shredding", paths: [file], pin: "", passes: 7, confirmed: false }), /Confirm shredding/);
  await assert.rejects(h.invoke("files-run", { action: "encrypt", paths: [file], pin: "" }, {}), /cannot run/);
  assert.equal(h.workerCalls.length, 0);
});

test("shredding requires the reviewed selection generation, including after re-selection", async (t) => {
  const h = harness(t), file = h.createFile("reviewed.txt");
  const [first] = await h.invoke("files-add", [file]);
  const [unchanged] = await h.invoke("files-add", [file]);
  assert.equal(typeof first.selectionToken, "string"); assert.ok(first.selectionToken.length > 0);
  assert.equal(unchanged.selectionToken, first.selectionToken);
  const request = { action: "shredding", paths: [file], pin: "", passes: 3, confirmed: true };
  await assert.rejects(h.invoke("files-run", request), /changed|select/i);
  fs.appendFileSync(file, " altered");
  const [replacement] = await h.invoke("files-add", [file]);
  assert.notEqual(replacement.selectionToken, first.selectionToken);
  await assert.rejects(h.invoke("files-run", { ...request, selectionTokens: [first.selectionToken] }), /changed|select/i);
  assert.equal(h.workerCalls.length, 0);
  assert.equal(fs.readFileSync(file, "utf8"), "disposable test content altered");
});

test("preflight locks concurrent file/key work and passes exact reviewed identity to the worker", async (t) => {
  const h = harness(t), file = h.createFile("approved.txt");
  const [selected] = await h.invoke("files-add", [file]);
  const stat = fs.lstatSync(file, { bigint: true }), gate = h.deferNextStat(file), done = h.fileDone();
  const start = h.invoke("files-run", { action: "shredding", paths: [file], selectionTokens: [selected.selectionToken], pin: "", passes: 7, confirmed: true });
  await gate.entered;
  try {
    await assert.rejects(h.invoke("files-run", { action: "encrypt", paths: [file], pin: "" }), /already running/);
    await assert.rejects(h.invoke("key-create", { pin: "" }), /current file or key/);
    assert.equal(h.workerCalls.length, 0);
  } finally { gate.release(); }
  assert.equal((await start).started, true); assert.equal((await done).success, true);
  assert.equal(h.workerCalls.length, 1);
  const approved = h.workerCalls[0];
  assert.equal(approved.path, file); assert.equal(approved.action, "shredding"); assert.equal(approved.passes, 7);
  assert.deepEqual({ ...approved.approvedIdentity }, {
    dev: stat.dev.toString(), ino: stat.ino.toString(), size: stat.size.toString(),
    mtimeFiletime: (stat.mtimeNs / 100n + 116444736000000000n).toString(),
  });
  assert.equal(fs.readFileSync(file, "utf8"), "disposable test content");
});

test("a file changed after selection is rejected before any worker can run", async (t) => {
  const h = harness(t), file = h.createFile("changed.txt");
  const [selected] = await h.invoke("files-add", [file]);
  fs.appendFileSync(file, " changed after review");
  await assert.rejects(h.invoke("files-run", { action: "shredding", paths: [file], selectionTokens: [selected.selectionToken], pin: "", passes: 3, confirmed: true }), /changed/i);
  assert.equal(h.workerCalls.length, 0); assert.equal(fs.existsSync(file), true);
  const [fresh] = await h.invoke("files-add", [file]);
  const done = h.fileDone();
  await h.invoke("files-run", { action: "shredding", paths: [file], selectionTokens: [fresh.selectionToken], pin: "", passes: 3, confirmed: true });
  assert.equal((await done).success, true); assert.equal(h.workerCalls.length, 1);
});

test("vault deletion requires the exact review token and preserves a replacement after polling", async (t) => {
  const h = harness(t), [reviewed] = h.list();
  assert.equal(typeof reviewed.deleteToken, "string");
  await assert.rejects(h.invoke("vault-delete", { path: reviewed.path, name: reviewed.name }), /review|confirm/i);
  fs.renameSync(reviewed.path, reviewed.path + ".original");
  fs.writeFileSync(reviewed.path, Buffer.alloc(131072, 2));
  const [replacement] = h.list();
  assert.notEqual(replacement.deleteToken, reviewed.deleteToken);
  await assert.rejects(h.invoke("vault-delete", { path: reviewed.path, name: reviewed.name, token: reviewed.deleteToken }), /changed|review/i);
  assert.equal(h.trashCalls.length, 0); assert.equal(fs.readFileSync(reviewed.path)[0], 2);
  assert.equal(await h.invoke("vault-delete", { path: replacement.path, name: replacement.name, token: replacement.deleteToken }), true);
  assert.deepEqual(h.trashCalls, [replacement.path]); assert.equal(h.list().length, 0);
});

test("closing waits for successful durable shutdown acknowledgement before ending the engine", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary" }) + "\n");
  let prevented = 0;
  h.app.emit("before-quit", { preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(h.commands.at(-1), "prepare_shutdown");
  assert.equal(h.commands.includes("exit"), false);
  assert.equal(h.backend.stdin.writableEnded, false);
  assert.equal(h.quitCalls, 0); assert.equal(h.killCalls, 0);
  // An acknowledgement is necessary but the child must also exit before quit.
  h.backend.stdout.write('{"action":"vault_shutdown","success":true,"mountedPath":"","mountedMode":""}\n');
  assert.equal(h.commands.at(-1), "exit");
  assert.equal(h.backend.stdin.writableEnded, true);
  assert.equal(h.quitCalls, 0);
  h.backend.emit("close", 0);
  assert.equal(h.quitCalls, 1); assert.equal(h.killCalls, 0);
});

test("failed durable close preserves mounted recovery state and permits a deliberate retry", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.app.emit("before-quit", { preventDefault() {} });
  h.backend.stdout.write(JSON.stringify({ action: "vault_shutdown", success: false, mountedPath: h.vaultPath, mountedMode: "primary", recoveryPending: true, message: "Fixture flush failure" }) + "\n");
  const [retained] = h.list();
  assert.equal(retained.mounted, true);
  assert.equal(h.backend.stdin.writableEnded, false);
  assert.equal(h.commands.includes("exit"), false);
  assert.equal(h.quitCalls, 0); assert.equal(h.killCalls, 0);
  assert.equal(h.invoke("vault-state").mounted.recoveryPending, true);
  h.app.emit("before-quit", { preventDefault() {} });
  assert.equal(h.commands.filter((command) => command === "prepare_shutdown").length, 2);
  h.backend.stdout.write('{"action":"vault_shutdown","success":true,"mountedPath":"","mountedMode":""}\n');
  h.backend.emit("close", 0);
  assert.equal(h.quitCalls, 1);
});

test("shutdown timeout keeps the native host alive and never forces termination", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.app.emit("before-quit", { preventDefault() {} });
  h.fireShutdownTimeout();
  assert.equal(h.backend.stdin.writableEnded, false);
  assert.equal(h.commands.includes("exit"), false);
  assert.equal(h.killCalls, 0); assert.equal(h.quitCalls, 0);
  assert.ok(h.delivered.some((message) => message.action === "error" && /kept the engine running/.test(message.message)));
  h.app.emit("before-quit", { preventDefault() {} });
  assert.equal(h.commands.filter((command) => command === "prepare_shutdown").length, 2);
});

test("vault creation needs 12-character passwords and rejects empty, null-containing or identical volume passwords", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  const bytes = (text) => new TextEncoder().encode(text);
  const LONG = "Primary 2026", OTHER = "Second 2026!", ARABIC = "مرحبا بالعالم"; // exactly 12, 12 and 13 characters
  const primary = bytes(LONG), hidden = bytes(ARABIC);
  h.ipcMain.emit("vault-create", h.event, { name: "Short", sizeGB: 1, primaryPassword: primary, isDeniable: true, hiddenPassword: hidden });
  const command = h.commands.find((value) => value.startsWith("create_vault_v2|"));
  assert.ok(command, "12-character passwords must reach the native protocol");
  const fields = command.split("|").slice(1).map(decodeURIComponent);
  assert.equal(fields[3], LONG);
  assert.equal(fields[4], ARABIC);
  assert.ok(primary.every((b) => b === 0) && hidden.every((b) => b === 0), "received password bytes must be zeroed");
  h.backend.stdout.write('{"action":"vault_created","success":false,"message":"Fixture completed"}\n');
  const request = { name: "Short", sizeGB: 1, isDeniable: true };
  for (const [invalid, message] of [
    [{ primaryPassword: bytes(""), hiddenPassword: bytes(OTHER) }],
    [{ primaryPassword: bytes("a\0b" + LONG), hiddenPassword: bytes(OTHER) }],
    [{ primaryPassword: null, hiddenPassword: bytes(OTHER) }],
    [{ primaryPassword: LONG, hiddenPassword: bytes(OTHER) }],
    [{ primaryPassword: bytes(LONG), hiddenPassword: bytes("") }],
    [{ primaryPassword: bytes(LONG), hiddenPassword: bytes("a\0b" + OTHER) }],
    [{ primaryPassword: bytes(LONG), hiddenPassword: bytes(LONG) }],
    [{ primaryPassword: bytes(LONG), hiddenPassword: OTHER }],
    [{ primaryPassword: bytes("a"), hiddenPassword: bytes(OTHER) }, /at least 12 characters/],
    [{ primaryPassword: bytes("Primary 202"), hiddenPassword: bytes(OTHER) }, /at least 12 characters/],
    [{ primaryPassword: bytes(LONG), hiddenPassword: bytes("b") }, /at least 12 characters/],
    // Six Arabic letters are 12 bytes but only 6 characters.
    [{ primaryPassword: bytes(LONG), hiddenPassword: bytes("بببببب") }, /at least 12 characters/],
  ]) {
    h.ipcMain.emit("vault-create", h.event, { ...request, ...invalid });
    assert.equal(h.delivered.at(-1).action, "vault_created");
    assert.equal(h.delivered.at(-1).success, false);
    if (message) assert.match(h.delivered.at(-1).message, message);
  }
  assert.equal(h.commands.filter((value) => value.startsWith("create_vault_v2|")).length, 1);
});

test("password bytes reach the engine exactly as encodeURIComponent would encode the text, and are zeroed", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  const text = "Pa ss|%€😀\\'()*!~._-ÿ";
  const password = new TextEncoder().encode(text);
  h.ipcMain.emit("vault-mount", h.event, { path: h.vaultPath, password, mode: "auto" });
  const mount = h.commands.find((command) => command.startsWith("mount_vault_v2|"));
  assert.equal(mount, "mount_vault_v2|" + [h.vaultPath, text, "auto"].map(encodeURIComponent).join("|"));
  assert.ok(password.every((b) => b === 0), "received password bytes must be zeroed");
  h.backend.stdout.write('{"action":"vault_mounted","success":false,"mountedPath":"","mountedMode":"","message":"Wrong password"}\n');
  // Opening keeps accepting short passwords: vaults made before the 12-character minimum must still open.
  h.ipcMain.emit("vault-mount", h.event, { path: h.vaultPath, password: new TextEncoder().encode("a"), mode: "auto" });
  assert.equal(h.commands.at(-1), "mount_vault_v2|" + [h.vaultPath, "a", "auto"].map(encodeURIComponent).join("|"));
  h.backend.stdout.write('{"action":"vault_mounted","success":false,"mountedPath":"","mountedMode":"","message":"Wrong password"}\n');
  const refused = new TextEncoder().encode("refused\0password");
  h.ipcMain.emit("vault-mount", h.event, { path: h.vaultPath, password: refused, mode: "auto" });
  h.ipcMain.emit("vault-mount", h.event, { path: h.vaultPath, password: "a string password", mode: "auto" });
  assert.equal(h.commands.filter((command) => command.startsWith("mount_vault_v2|")).length, 2);
  assert.ok(refused.every((b) => b === 0), "refused password bytes must be zeroed too");
});

test("refused requests still zero their password bytes, and an unencodable vault name does not leave creation stuck", async (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  const bytes = (text) => new TextEncoder().encode(text);
  const stranger = { sender: {}, reply() {} };
  const primary = bytes("first"), hidden = bytes("second"), mount = bytes("third"), backup = bytes("fourth");
  h.ipcMain.emit("vault-create", stranger, { name: "Other", sizeGB: 1, primaryPassword: primary, isDeniable: true, hiddenPassword: hidden });
  h.ipcMain.emit("vault-mount", stranger, { path: h.vaultPath, password: mount, mode: "auto" });
  await assert.rejects(async () => h.invoke("key-export", { pin: "", password: backup }, {}, {}));
  for (const value of [primary, hidden, mount, backup]) assert.ok(value.every((b) => b === 0), "refused password bytes must be zeroed");
  assert.equal(h.commands.filter((value) => /^(create|mount)_vault_v2\|/.test(value)).length, 0);
  h.ipcMain.emit("vault-create", h.event, { name: "Bad\uD800name", sizeGB: 1, primaryPassword: bytes("Generated 2026"), isDeniable: false });
  assert.equal(h.delivered.at(-1).action, "vault_created");
  assert.equal(h.delivered.at(-1).success, false);
  h.ipcMain.emit("vault-create", h.event, { name: "Good", sizeGB: 1, primaryPassword: bytes("Generated 2026"), isDeniable: false });
  assert.equal(h.commands.filter((value) => value.startsWith("create_vault_v2|")).length, 1, "a failed encoding must not leave creation busy");
});

test("file jobs default to retaining originals and pass an explicit boolean policy plus Recycle Bin callback", async (t) => {
  for (const action of ["encrypt", "decrypt"]) {
    for (const policy of [undefined, true, false]) {
      await t.test(`${action}, keepOriginals=${String(policy)}`, async (t) => {
        const h = harness(t);
        const file = h.createFile(action === "decrypt" ? "selected.AuraCrypt" : "selected.txt");
        const [selected] = await h.invoke("files-add", [file]);
        const done = h.fileDone();
        await h.invoke("files-run", {
          action, paths: [file], pin: "", selectionTokens: [selected.selectionToken],
          ...(policy === undefined ? {} : { keepOriginals: policy }),
        });
        const completed = await done;
        assert.equal(completed.success, true);
        assert.equal(completed.job.keepOriginals, policy !== false);
        assert.equal(h.workerCalls.length, 1);
        const call = h.workerCalls[0];
        assert.equal(call.keepOriginals, policy !== false);
        assert.equal(call.path, file);
        assert.equal(typeof call.recycleOriginal, "function");
        assert.equal(h.trashCalls.length, 0, "main must delegate recycling after verification to the service");
        assert.equal(fs.existsSync(file), true);
        // Exercise only the supplied OS boundary stub, against this fixture.
        if (policy === false) {
          await call.recycleOriginal(file);
          assert.deepEqual(h.trashCalls, [file]);
          assert.equal(fs.existsSync(file + ".trashed"), true);
        }
      });
    }
  }
});

test("file jobs reject nonboolean retention settings before invoking a worker", async (t) => {
  const h = harness(t), file = h.createFile("invalid-policy.txt");
  const [selected] = await h.invoke("files-add", [file]);
  for (const keepOriginals of [null, 0, 1, "false", {}, []]) {
    await assert.rejects(h.invoke("files-run", {
      action: "encrypt", paths: [file], pin: "", keepOriginals,
      selectionTokens: [selected.selectionToken],
    }), /whether to keep original files/i);
  }
  assert.equal(h.workerCalls.length, 0);
  assert.equal(h.trashCalls.length, 0);
  assert.equal(fs.existsSync(file), true);
});

test("turning retention off requires current selection tokens for every encrypt/decrypt target", async (t) => {
  for (const action of ["encrypt", "decrypt"]) {
    await t.test(action, async (t) => {
      const h = harness(t);
      const a = h.createFile(`first-${action}.txt`), b = h.createFile(`second-${action}.txt`);
      const [first, second] = await h.invoke("files-add", [a, b]);
      const request = { action, paths: [a, b], pin: "", keepOriginals: false };
      for (const tokens of [undefined, [], [first.selectionToken], [second.selectionToken, first.selectionToken]]) {
        await assert.rejects(h.invoke("files-run", {
          ...request, ...(tokens === undefined ? {} : { selectionTokens: tokens }),
        }), /changed|select/i);
      }
      fs.appendFileSync(a, " replacement selection");
      const [fresh] = await h.invoke("files-add", [a]);
      assert.notEqual(fresh.selectionToken, first.selectionToken);
      await assert.rejects(h.invoke("files-run", {
        ...request, selectionTokens: [first.selectionToken, second.selectionToken],
      }), /changed|select/i);
      assert.equal(h.workerCalls.length, 0);
      assert.equal(h.trashCalls.length, 0);
      const done = h.fileDone();
      await h.invoke("files-run", { ...request, selectionTokens: [fresh.selectionToken, second.selectionToken] });
      assert.equal((await done).success, true);
      assert.equal(h.workerCalls.length, 2);
      assert.ok(h.workerCalls.every((call) => call.keepOriginals === false));
    });
  }
});

test("the approved retention policy is captured before asynchronous preflight", async (t) => {
  for (const approved of [true, false]) {
    await t.test(`approved=${approved}`, async (t) => {
      const h = harness(t), file = h.createFile("captured-policy.txt");
      const [selected] = await h.invoke("files-add", [file]);
      const request = { action: "encrypt", paths: [file], pin: "", keepOriginals: approved, selectionTokens: [selected.selectionToken] };
      const gate = h.deferNextStat(file), done = h.fileDone();
      const start = h.invoke("files-run", request);
      await gate.entered;
      request.keepOriginals = !approved;
      gate.release();
      assert.equal((await start).started, true);
      const completed = await done;
      assert.equal(completed.job.keepOriginals, approved);
      assert.equal(h.workerCalls.length, 1);
      assert.equal(h.workerCalls[0].keepOriginals, approved);
    });
  }
});

test("retention warnings propagate without claiming that an original was recycled", async (t) => {
  const warning = "The output was verified, but the fixture Recycle Bin was unavailable. The original was retained.";
  const h = harness(t, { fileWorker: async () => ({
    output: "", message: "Saved output; fixture original retained.",
    originalDisposition: "retained-warning", warning,
  }) });
  const file = h.createFile("warning.txt"), [selected] = await h.invoke("files-add", [file]);
  const done = h.fileDone();
  await h.invoke("files-run", { action: "encrypt", paths: [file], pin: "", keepOriginals: false, selectionTokens: [selected.selectionToken] });
  const completed = await done;
  assert.equal(completed.success, true);
  assert.equal(completed.warning, true);
  assert.equal(completed.job.results[0].warning, warning);
  assert.equal(completed.job.results[0].originalDisposition, "retained-warning");
  assert.match(completed.message, /review.*(?:warning|attention)/i);
  assert.doesNotMatch(completed.message, /Originals moved/);
  assert.equal(h.trashCalls.length, 0);
  assert.equal(fs.existsSync(file), true);
});

test("a service-confirmed recycled original invalidates its old selection", async (t) => {
  const h = harness(t, { fileWorker: async (options) => {
    await options.recycleOriginal(options.path);
    return { output: "", message: "Fixture original recycled after verification.", originalDisposition: "recycled" };
  } });
  const file = h.createFile("recycled.txt"), [selected] = await h.invoke("files-add", [file]);
  const request = { action: "encrypt", paths: [file], pin: "", keepOriginals: false, selectionTokens: [selected.selectionToken] };
  const done = h.fileDone();
  await h.invoke("files-run", request);
  const completed = await done;
  assert.equal(completed.success, true);
  assert.equal(completed.job.results[0].originalDisposition, "recycled");
  assert.deepEqual(h.trashCalls, [file]);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(file + ".trashed"), true);
  await assert.rejects(h.invoke("files-run", request), /Select the files again/);
  assert.equal(h.workerCalls.length, 1);
});

test("an unreadable engine line is skipped and an open vault stays reported as open", async (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary" }) + "\n");
  h.backend.stdout.write("not json at all\n");
  h.backend.stdout.write('{"action":"vault_progress","success":true,"message":"after"}\n');
  const state = await h.invoke("vault-state");
  assert.equal(state.online, true);
  assert.equal(state.mounted.path, h.vaultPath);
  assert.equal(h.delivered.at(-1).message, "after");
  assert.equal(h.delivered.some((message) => message.action === "backend_status"), false);
});

test("the app can always close when the engine never became ready or has exited", (t) => {
  const starting = harness(t);
  let prevented = 0;
  starting.app.emit("before-quit", { preventDefault() { prevented++; } });
  assert.equal(prevented, 0, "a starting engine with nothing mounted must not block closing");
  assert.equal(starting.killCalls, 1);
  starting.window.emit("close", { preventDefault() { prevented++; } });
  assert.equal(prevented, 0, "the window close must not cancel the quit");
  const crashed = harness(t);
  crashed.backend.stdout.write('{"status":"ready"}\n');
  crashed.backend.emit("close", 1);
  crashed.app.emit("before-quit", { preventDefault() { prevented++; } });
  crashed.window.emit("close", { preventDefault() { prevented++; } });
  assert.equal(prevented, 0);
  // An engine that was working and then lost contact may still have a vault open: never kill it.
  const lost = harness(t);
  lost.backend.stdout.write('{"status":"ready"}\n');
  lost.backend.stdin.emit("error", new Error("pipe closed"));
  let held = 0;
  lost.app.emit("before-quit", { preventDefault() { held++; } });
  assert.equal(held, 1);
  assert.equal(lost.killCalls, 0);
});

test("Windows sign-out or shutdown with an open vault runs the safe close first", (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  let prevented = 0;
  h.window.emit("query-session-end", { preventDefault() { prevented++; } });
  assert.equal(prevented, 0, "nothing open: do not delay Windows");
  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary" }) + "\n");
  h.window.emit("query-session-end", { preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(h.quitCalls, 1);
});

test("closing the window keeps the app and vault in the tray; the tray menu locks, opens settings and exits", async (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  h.ipcMain.emit("window-close", h.event);
  assert.equal(h.window.visible, false);
  assert.equal(h.window.closed, undefined);
  assert.equal(h.quitCalls, 0);
  assert.equal(h.commands.length, 0, "hiding must not touch the vault");

  let menu = await h.openTrayMenu();
  assert.deepEqual([...menu.items.map((item) => item.label)], ["Open AuraCrypt", "Lock vault", "Settings", undefined, "Exit"]);
  assert.equal(menu.items[1].enabled, false);
  assert.equal(h.nativeTheme.themeSource, "light", "the menu follows the app theme");
  menu.emit("menu-will-close");
  assert.equal(h.nativeTheme.themeSource, "system");
  h.trayAction("Lock vault");
  assert.equal(h.commands.length, 0, "nothing is open to lock");

  h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary" }) + "\n");
  menu = await h.openTrayMenu();
  assert.equal(menu.items[1].enabled, true);
  h.trayAction("Lock vault");
  assert.equal(h.commands.at(-1), "dismount_vault");
  assert.equal(h.window.visible, false);
  h.backend.stdout.write('{"action":"vault_dismounted","success":false,"message":"Files are in use"}\n');
  assert.equal(h.window.visible, true, "a failed lock must be shown");

  h.window.close();
  h.trayAction("Settings");
  assert.equal(h.window.visible, true);
  assert.deepEqual({ ...h.delivered.at(-1) }, { action: "open_page", page: "settings" });
  h.trayAction("Open AuraCrypt");
  assert.deepEqual({ ...h.delivered.at(-1) }, { action: "open_page", page: "dashboard" });
  h.window.close();
  h.app.emit("second-instance");
  assert.equal(h.window.visible, true, "starting AuraCrypt again reopens the hidden window");
  h.trayAction("Exit");
  assert.equal(h.quitCalls, 1);
});

test("a second copy of the app exits instead of starting another engine", (t) => {
  const h = harness(t, { singleInstance: false });
  assert.equal(h.exitCalls, 1);
  assert.equal(h.launch, undefined, "the second copy must not start an engine");
});

test("leftover AuraCrypt temp folders from a crash are removed at startup; recent ones are kept", (t) => {
  const os = require("node:os");
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-job-stale-test-"));
  const recent = fs.mkdtempSync(path.join(os.tmpdir(), "auracrypt-key-recent-test-"));
  t.after(() => { fs.rmSync(stale, { recursive: true, force: true }); fs.rmSync(recent, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(stale, "staged-plaintext.txt"), "left behind by a crash");
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  harness(t);
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(recent), true);
});

test("the page cannot add a file the user never dropped or picked", async (t) => {
  const h = harness(t);
  const file = h.createFile("never-dropped.txt");
  await assert.rejects(async () => h.invokeWithoutDrop("files-add", [file]), /Add files or drag and drop/);
  const [dropped] = await h.invoke("files-add", [file]);
  assert.equal(dropped.path, file);
  // A drop is single-use: replaying the same paths later is refused.
  await assert.rejects(async () => h.invokeWithoutDrop("files-add", [file]), /Add files or drag and drop/);
});

function createVaultFile(directory, name) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${name}.vault`);
  fs.writeFileSync(file, Buffer.alloc(131072));
  return fs.realpathSync(file);
}

test("changing the vault folder persists and survives reload", async (t) => {
  const h = harness(t, { vaultDir: null });
  const chosen = path.join(h.root, "chosen-folder");
  const kept = createVaultFile(chosen, "kept");
  h.pickFolder(chosen);
  assert.equal(await h.invoke("vault-folder-change"), fs.realpathSync(chosen));
  assert.equal((await h.invoke("storage-info")).directory, fs.realpathSync(chosen));
  assert.ok(h.list().some((vault) => vault.path === kept));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(h.profile, "vault-folders.json"), "utf8")),
    [fs.realpathSync(chosen)],
  );
  const reloaded = harness(t, { vaultDir: null, root: h.root });
  assert.equal((await reloaded.invoke("storage-info")).directory, fs.realpathSync(chosen));
  assert.ok(reloaded.list().some((vault) => vault.path === kept));
});

test("cancelling the folder picker changes nothing", async (t) => {
  const h = harness(t, { vaultDir: null });
  const before = (await h.invoke("storage-info")).directory;
  h.pickFolder(undefined);
  assert.equal(await h.invoke("vault-folder-change"), null);
  assert.equal((await h.invoke("storage-info")).directory, before);
  assert.equal(fs.existsSync(path.join(h.profile, "vault-folders.json")), false);
});

test("V: cannot be chosen as the vault folder", async (t) => {
  const h = harness(t, { vaultDir: null });
  h.pickFolder("V:\\AuraCryptVaults");
  await assert.rejects(h.invoke("vault-folder-change"), /V:/);
  assert.equal((await h.invoke("storage-info")).directory, path.join(h.root, "AuraCryptVaults"));
});

test("vaults in earlier chosen folders stay listed after a change", async (t) => {
  const h = harness(t, { vaultDir: null });
  const first = path.join(h.root, "first-folder"), second = path.join(h.root, "second-folder");
  const alpha = createVaultFile(first, "alpha"), beta = createVaultFile(second, "beta");
  h.pickFolder(first);
  await h.invoke("vault-folder-change");
  assert.ok(h.list().some((vault) => vault.path === alpha));
  h.pickFolder(second);
  await h.invoke("vault-folder-change");
  const listed = h.list().map((vault) => vault.path);
  assert.ok(listed.includes(alpha), "the earlier folder's vault must stay listed");
  assert.ok(listed.includes(beta));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(h.profile, "vault-folders.json"), "utf8")),
    [fs.realpathSync(second), fs.realpathSync(first)],
  );
});

test("a corrupt saved folder file falls back to the default", async (t) => {
  for (const contents of [
    "not json",
    JSON.stringify("folder"),
    JSON.stringify(["relative-folder"]),
    JSON.stringify([42]),
  ]) {
    await t.test(contents, async (t) => {
      const h = harness(t, { vaultDir: null, vaultFolders: contents });
      assert.equal(
        (await h.invoke("storage-info")).directory,
        path.join(h.root, "AuraCryptVaults"),
      );
    });
  }
});

test("only the main window can change the vault folder", async (t) => {
  const h = harness(t, { vaultDir: null });
  h.pickFolder(path.join(h.root, "somewhere"));
  await assert.rejects(h.invoke("vault-folder-change", undefined, {}), /cannot perform/);
  assert.equal(fs.existsSync(path.join(h.profile, "vault-folders.json")), false);
});

function updatingHarness(t, options) {
  const updates = { version: "0.2.13", ...release(t, options) };
  const h = harness(t, { updates });
  h.backend.stdout.write('{"status":"ready"}\n');
  const mount = () => h.backend.stdout.write(JSON.stringify({ action: "vault_mounted", success: true, mountedPath: h.vaultPath, mountedMode: "primary" }) + "\n");
  const status = async (wanted) => { await until(() => h.invoke("update-state").status === wanted); return h.invoke("update-state"); };
  const quit = () => { let held = false; h.app.emit("before-quit", { preventDefault() { held = true; } }); return held; };
  return { h, updates, mount, status, quit };
}

test("no update request is made until the user asks, and only the main window can ask", async (t) => {
  const { h, updates, status } = updatingHarness(t);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(updates.requests.length, 0);
  for (const channel of ["update-state", "update-check", "update-start", "update-confirm", "update-cancel", "update-notes"])
    assert.throws(() => h.invoke(channel, undefined, {}), /cannot perform/);
  h.invoke("update-check");
  await status("available");
  assert.equal(updates.requests.length, 1);
  await h.invoke("update-notes");
  assert.deepEqual(h.opened, ["https://github.com/ameeralawadi/AuraCrypt/releases/tag/v0.2.14"]);
});

test("an update with a vault open asks first, locks it through the safe exit, then starts setup", async (t) => {
  const { h, mount, status, quit } = updatingHarness(t);
  mount();
  h.invoke("update-check"); await status("available");
  h.invoke("update-start");
  assert.equal((await status("confirm")).vault, "sample");
  h.invoke("update-cancel");
  await status("available");
  assert.equal(h.quitCalls, 0);

  h.invoke("update-start"); await status("confirm");
  h.invoke("update-confirm"); await status("restarting");
  assert.equal(h.quitCalls, 1);
  assert.equal(quit(), true, "the vault must be closed first");
  assert.equal(h.commands.at(-1), "prepare_shutdown|if_unused");
  assert.equal(h.setups.length, 0);
  h.backend.stdout.write('{"action":"vault_shutdown","success":true,"mountedPath":""}\n');
  h.backend.emit("close", 0);
  assert.equal(quit(), false);
  let held = false;
  h.app.emit("will-quit", { preventDefault() { held = true; } });
  assert.equal(held, true);
  await until(() => h.setups.length);
  assert.deepEqual(h.setups[0].args, ["/passive", "/norestart", "-update"]);
  assert.equal(path.basename(h.setups[0].file), "AuraCrypt-Setup-0.2.14.exe");
  assert.equal(h.exitCalls, 0);
  h.setups[0].setup.emit("spawn");
  assert.equal(h.exitCalls, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.profile, "update-pending.json"), "utf8")).version, "0.2.14");
});

test("a vault that can't be locked stops the update and is named", async (t) => {
  const { h, mount, status, quit } = updatingHarness(t);
  mount();
  h.invoke("update-check"); await status("available");
  h.invoke("update-start"); await status("confirm");
  h.invoke("update-confirm"); await status("restarting");
  quit();
  h.backend.stdout.write(JSON.stringify({ action: "vault_shutdown", success: false, mountedPath: h.vaultPath, mountedMode: "primary", message: "A file in the vault is open. Close it, then try again." }) + "\n");
  assert.equal((await status("failed")).message, "Couldn’t lock sample. A file in the vault is open. Close it, then try again.");
  quit();
  assert.equal(h.commands.at(-1), "prepare_shutdown", "a normal Exit is unchanged");
  h.app.emit("will-quit", { preventDefault() { assert.fail("setup must not start later"); } });
  assert.equal(h.setups.length, 0);
});

test("an engine that stops answering during the update exit also stops the update", async (t) => {
  const { h, status, quit } = updatingHarness(t);
  h.invoke("update-check"); await status("available");
  h.invoke("update-start"); await status("restarting");
  quit();
  h.fireShutdownTimeout();
  await status("failed");
  assert.equal(h.setups.length, 0);
});

test("if setup can't start, AuraCrypt opens again", async (t) => {
  const { h, status, quit } = updatingHarness(t);
  h.invoke("update-check"); await status("available");
  h.invoke("update-start"); await status("restarting");
  quit();
  h.backend.stdout.write('{"action":"vault_shutdown","success":true,"mountedPath":""}\n');
  h.app.emit("will-quit", { preventDefault() {} });
  await until(() => h.setups.length);
  h.setups[0].setup.emit("error", new Error("blocked"));
  assert.equal(h.relaunches, 1);
  assert.equal(h.exitCalls, 1);
});

test("an installer swapped while the vault closes is never started", async (t) => {
  const before = new Set(fs.readdirSync(os.tmpdir()));
  const { h, status, quit } = updatingHarness(t);
  h.invoke("update-check"); await status("available");
  h.invoke("update-start"); await status("restarting");
  const name = "AuraCrypt-Setup-0.2.14.exe";
  const folder = fs.readdirSync(os.tmpdir()).find((item) => !before.has(item) && fs.existsSync(path.join(os.tmpdir(), item, name)));
  fs.writeFileSync(path.join(os.tmpdir(), folder, name), "swapped");
  quit();
  h.backend.stdout.write('{"action":"vault_shutdown","success":true,"mountedPath":""}\n');
  h.app.emit("will-quit", { preventDefault() {} });
  await until(() => h.relaunches);
  assert.equal(h.setups.length, 0);
  assert.equal(h.exitCalls, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.profile, "update-pending.json"), "utf8")).version, "0.2.14", "the next start reports the failure");
});

test("the next start reports the result once, whether the update worked or not", (t) => {
  const first = harness(t, { updates: { version: "0.2.13" } });
  const marker = path.join(first.profile, "update-pending.json");
  const start = (version) => harness(t, { root: first.root, updates: { version } }).invoke("update-state");
  fs.writeFileSync(marker, JSON.stringify({ version: "0.2.14" }));
  assert.equal(start("0.2.14").updated, "0.2.14");
  assert.equal(start("0.2.14").updated, "", "reported once");
  fs.writeFileSync(marker, JSON.stringify({ version: "0.2.14" }));
  assert.equal(start("0.2.13").status, "failed");
  fs.writeFileSync(marker, "damaged");
  assert.equal(start("0.2.13").status, "idle");
});

// Read the channel lists from preload itself so a channel added there is covered automatically.
const preloadSource = fs.readFileSync(path.join(__dirname, "../preload.cjs"), "utf8");
const preloadSet = (name) => [...preloadSource.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]`))[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const handleChannels = preloadSet("requests");
const sendChannels = [...preloadSet("sends"), "files-dropped"];
const foreignRefusal = /cannot|Only the main AuraCrypt window/;
const malformed = [undefined, null, "text", 7, [], {}, { path: 7, password: "x", pin: 5, paths: "x", action: {} }];

test("every preload channel refuses a foreign sender", async (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  const before = { commands: h.commands.length, delivered: h.delivered.length, workers: h.workerCalls.length, dialogs: h.dialogCalls.length };
  const stranger = { sender: {}, senderFrame: {}, reply() { throw Error("a foreign sender must get no reply"); } };
  for (const channel of handleChannels) {
    const call = () => h.invoke(channel, { question: "x", path: h.vaultPath, paths: [h.vaultPath] }, {}, {});
    if (channel === "vault-state" || channel === "file-job-state") assert.equal(await call(), null, channel);
    else await assert.rejects(async () => call(), foreignRefusal, channel);
  }
  for (const channel of sendChannels) h.ipcMain.emit(channel, stranger, { name: "X", path: h.vaultPath });
  assert.equal(h.commands.length, before.commands);
  assert.equal(h.delivered.length, before.delivered);
  assert.equal(h.workerCalls.length, before.workers);
  assert.equal(h.dialogCalls.length, before.dialogs);
  assert.equal(h.window.closed, undefined);
});

test("every preload channel with arguments survives malformed payloads from the main window", async (t) => {
  const h = harness(t);
  h.backend.stdout.write('{"status":"ready"}\n');
  for (const channel of ["files-add", "files-run", "vault-delete", "reveal-path", "key-create", "key-verify", "key-export", "key-import"])
    for (const payload of malformed)
      await assert.rejects(async () => {
        const result = await h.invoke(channel, payload);
        if (Array.isArray(result) && !result.length) throw Error("an empty selection is harmless");
        return result;
      }, () => true, `${channel} ${JSON.stringify(payload)}`);
  for (const payload of malformed) await h.invoke("files-pick", payload);
  for (const channel of ["vault-create", "vault-mount", "files-dropped"])
    for (const payload of malformed) h.ipcMain.emit(channel, h.event, payload);
  assert.equal(h.commands.filter((value) => /^(create|mount)_vault_v2\|/.test(value)).length, 0);
  assert.equal(h.workerCalls.length, 0);
});
