// Worker thread for the assistant's intent model, so a ~0.3 s classification never blocks the main process.
// Loads assistant-model/, checks every file against the SHA-256 in manifest.json, then answers {id, text} messages.
// Question text is never logged or stored.
const { parentPort, workerData } = require("node:worker_threads");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createModel } = require("./assistant-model.cjs");

let model;
try {
  const dir = workerData.dir;
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  if (manifest.format !== 1 || !Array.isArray(manifest.labels) || !(manifest.temperature > 0)) throw new Error("unsupported manifest");
  const read = (name) => {
    const bytes = fs.readFileSync(path.join(dir, name));
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== manifest.files?.[name]) throw new Error(`${name} does not match its checksum`);
    return bytes;
  };
  model = createModel(read("intent-model.bin"), JSON.parse(read("tokenizer.json").toString("utf8")), manifest);
  parentPort.postMessage({ type: "ready", labels: model.labels });
} catch (error) {
  parentPort.postMessage({ type: "failed", reason: error.message });
}

parentPort.on("message", ({ id, text }) => {
  if (!model || typeof text !== "string") return parentPort.postMessage({ id, top: null });
  try {
    parentPort.postMessage({ id, top: model.classify(text).slice(0, 4) });
  } catch {
    parentPort.postMessage({ id, top: null });
  }
});
