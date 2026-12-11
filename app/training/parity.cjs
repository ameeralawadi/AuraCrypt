// Checks the JavaScript runtime against PyTorch: same token ids, same intent, close logits; reports speed.
const fs = require("node:fs");
const path = require("node:path");
const { createModel } = require("../assistant-model.cjs");
const dir = path.join(__dirname, "..", "assistant-model");
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
const model = createModel(fs.readFileSync(path.join(dir, "intent-model.bin")), JSON.parse(fs.readFileSync(path.join(dir, "tokenizer.json"), "utf8")), manifest);
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "out", "export", "parity.json"), "utf8"));
let sameIds = 0, sameIntent = 0, maxDiff = 0, correct = 0;
const mismatches = [];
const start = process.hrtime.bigint();
for (const c of cases) {
  const ids = model.encode(c.text);
  const idsMatch = ids.length === c.ids.length && ids.every((v, i) => v === c.ids[i]);
  sameIds += idsMatch;
  if (!idsMatch && mismatches.length < 8) mismatches.push(`${c.text}\n   js ${ids.join(",")}\n   py ${c.ids.join(",")}`);
  const logits = model.logits(c.text);
  const top = logits.indexOf(Math.max(...logits));
  sameIntent += top === c.logits.indexOf(Math.max(...c.logits));
  correct += manifest.labels[top] === c.label;
  if (idsMatch) maxDiff = Math.max(maxDiff, ...Array.from(logits, (v, i) => Math.abs(v - c.logits[i])));
}
const ms = Number(process.hrtime.bigint() - start) / 1e6 / cases.length;
console.log(`token ids identical: ${sameIds}/${cases.length}`);
console.log(`same intent as PyTorch: ${sameIntent}/${cases.length}; largest logit difference ${maxDiff.toFixed(4)}`);
console.log(`accuracy in JavaScript: ${(100 * correct / cases.length).toFixed(1)}%; ${ms.toFixed(1)} ms per question`);
if (mismatches.length) console.log("token mismatches:\n" + mismatches.join("\n"));
process.exitCode = sameIntent / cases.length >= 0.995 ? 0 : 1;
