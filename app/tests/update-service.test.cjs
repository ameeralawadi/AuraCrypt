const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createUpdater, isNewer } = require("../update-service.cjs");
const { release, until } = require("./update-fixture.cjs");

function updater(t, options = {}, overrides = {}) {
  const served = release(t, options), states = [], installs = [];
  const app = { busy: false, vault: null };
  const u = createUpdater({
    version: "0.2.13", fetch: served.fetch, publicKeys: served.publicKeys, pollMs: 5,
    isBusy: () => app.busy, openVault: () => app.vault,
    install: (update) => installs.push(update), onState: (state) => states.push(state), ...overrides,
  });
  t.after(() => installs.forEach(({ file }) => fs.rmSync(path.dirname(file), { recursive: true, force: true })));
  return { u, served, states, installs, app };
}
const statuses = (states) => [...new Set(states.map((state) => state.status))];
const gone = () => new Response("{}", { status: 404 });

test("versions compare by number and anything unusual is refused", () => {
  assert.equal(isNewer("0.2.14", "0.2.13"), true);
  assert.equal(isNewer("0.10.0", "0.9.9"), true);
  assert.equal(isNewer("0.2.13", "0.2.13"), false);
  assert.equal(isNewer("0.2.9", "0.2.13"), false);
  for (const odd of ["", "1.0", "1.0.0-beta", "../../x", undefined, null]) assert.equal(isNewer(odd, "0.2.13"), false);
});

test("a check reports no release, the same version, a newer one, or no connection", async (t) => {
  const { u, served } = updater(t);
  served.respond = gone;
  await u.check(); assert.equal(u.state().status, "unpublished", "404: never reported as the newest version");
  served.respond = () => new Response(JSON.stringify({ tag_name: "v0.2.13" }));
  await u.check(); assert.equal(u.state().status, "current");
  served.respond = () => { throw Error("offline"); };
  await u.check(); assert.equal(u.state().status, "offline");
  for (const bad of [new Response("not json"), new Response("{}"), new Response("{}", { status: 403 }), new Response('{"tag_name":"v9.9.9/../x"}')]) {
    served.respond = () => bad;
    await u.check(); assert.equal(u.state().status, "offline");
  }
  served.respond = null;
  await u.check(); assert.equal(u.state().status, "available"); assert.equal(u.state().version, "0.2.14");
  assert.equal(served.requests.every(({ url }) => url === "https://api.github.com/repos/ameeralawadi/AuraCrypt/releases/latest"), true, "a check never downloads");
  assert.deepEqual(served.requests[0].options.headers, { "User-Agent": "AuraCrypt" });
  assert.equal(served.requests[0].options.credentials, "omit");
});

test("a signed update is downloaded, verified and handed to setup", async (t) => {
  const { u, served, states, installs } = updater(t);
  await u.check(); await u.start();
  assert.deepEqual(statuses(states), ["checking", "available", "downloading", "restarting"]);
  assert.ok(states.some((state) => state.percent === 100));
  assert.equal(installs.length, 1);
  assert.deepEqual(fs.readFileSync(installs[0].file), served.installer);
});

test("changed, wrongly signed, relabelled or oversized updates are refused and deleted", async (t) => {
  const cases = {
    "changed installer": [{}, (s) => { s.installer = Buffer.from(s.installer); s.installer[5] ^= 1; }],
    "truncated installer": [{}, (s) => { s.installer = s.installer.subarray(0, 1000); }],
    "oversized installer": [{}, (s) => { s.installer = Buffer.concat([s.installer, Buffer.alloc(10)]); }],
    "another key": [{}, (s, other) => { s.publicKeys = other.publicKeys; }],
    "unsigned details": [{}, (s) => { s.manifest = JSON.stringify({ payload: "{}", signature: "" }); }],
    "older signed release under a new tag": [{ signedVersion: "0.2.12" }, () => {}],
    "missing details": [{}, (s) => { s.respond = (url) => url.endsWith("/update.json") ? gone() : null; }],
  };
  for (const [name, [options, tamper]] of Object.entries(cases))
    await t.test(name, async (t) => {
      const served = release(t, options);
      tamper(served, release(t));
      const before = new Set(fs.readdirSync(require("node:os").tmpdir()));
      const { u, installs } = updater(t, {}, { fetch: served.fetch, publicKeys: served.publicKeys });
      await u.check(); await u.start();
      assert.equal(u.state().status, "failed");
      assert.equal(installs.length, 0);
      const left = fs.readdirSync(require("node:os").tmpdir()).filter((item) => !before.has(item) && /^auracrypt-update-(?!fixture)/.test(item));
      assert.deepEqual(left, [], "the refused download must be deleted");
    });
});

test("Cancel stops a download, and a lost connection fails without changing anything", async (t) => {
  const { u, served, installs } = updater(t);
  const partial = (end) => (url, { signal }) => url.endsWith(".exe") ? new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(served.installer.subarray(0, 150000));
      signal.addEventListener("abort", () => { try { controller.error(Error("aborted")); } catch { /* already failed */ } });
      if (end) setTimeout(() => controller.error(Error("connection lost")), 20);
    },
  })) : null;
  served.respond = partial(false);
  await u.check();
  const run = u.start();
  await until(() => u.state().percent === 50);
  u.cancel(); await run;
  assert.equal(u.state().status, "available");
  served.respond = partial(true);
  await u.start();
  assert.equal(u.state().status, "failed");
  served.respond = null;
  await u.start();
  assert.equal(installs.length, 1, "Try again works after a failure");
});

test("a running file job finishes first, and waiting can be cancelled", async (t) => {
  const { u, served, installs, app } = updater(t);
  await u.check(); app.busy = true;
  let run = u.start();
  await until(() => u.state().status === "waiting");
  u.cancel(); await run;
  assert.equal(u.state().status, "available");
  run = u.start();
  await until(() => u.state().status === "waiting");
  assert.equal(served.requests.length, 1, "nothing is downloaded while waiting");
  app.busy = false; await run;
  assert.equal(installs.length, 1);
});

test("a vault opened during the download is never locked without asking", async (t) => {
  const { u, served, installs, app } = updater(t);
  await u.check();
  served.respond = (url) => { if (url.endsWith(".exe")) app.vault = { path: "a", name: "Personal" }; return null; };
  await u.start();
  assert.equal(u.state().status, "confirm"); assert.equal(u.state().vault, "Personal");
  app.vault = { path: "b", name: "Work" };
  await u.confirm();
  assert.equal(u.state().status, "confirm", "consent covers only the vault that was named");
  assert.equal(u.state().vault, "Work");
  await u.confirm();
  assert.equal(installs.length, 1);
  assert.equal(served.requests.filter(({ url }) => url.endsWith(".exe")).length, 1, "the verified download is reused");
});

test("a file swapped after the download is caught before setup starts", async (t) => {
  const { u, served, installs, app } = updater(t);
  await u.check();
  served.respond = (url) => { if (url.endsWith(".exe")) app.vault = { path: "a", name: "Personal" }; return null; };
  const before = new Set(fs.readdirSync(require("node:os").tmpdir()));
  await u.start();
  const folder = fs.readdirSync(require("node:os").tmpdir()).find((item) => !before.has(item) && /^auracrypt-update-(?!fixture)/.test(item));
  fs.writeFileSync(path.join(require("node:os").tmpdir(), folder, "AuraCrypt-Setup-0.2.14.exe"), "swapped");
  await u.confirm();
  assert.equal(u.state().status, "failed");
  assert.equal(installs.length, 0);
});
