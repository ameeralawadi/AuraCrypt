// Scores the shipped JavaScript model on a jsonl test file, per language.
// Usage: node evaluate.cjs <file.jsonl> [--errors]   (language from "lang", else Arabic script => ar, else en)
const fs = require("node:fs");
const path = require("node:path");
const { createModel } = require("../assistant-model.cjs");
const dir = path.join(__dirname, "..", "assistant-model");
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
const model = createModel(fs.readFileSync(path.join(dir, "intent-model.bin")), JSON.parse(fs.readFileSync(path.join(dir, "tokenizer.json"), "utf8")), manifest);
const file = process.argv[2];
if (!file) throw new Error("usage: node evaluate.cjs <file.jsonl> [--errors]");
const rows = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
const stats = {}, errors = [];
for (const row of rows) {
  const lang = row.lang || (/[؀-ۿ]/.test(row.text) ? "ar" : "en");
  const [top, second] = model.classify(row.text);
  const ok = top.label === row.label;
  const length = row.text.trim().split(/\s+/).length >= 4 ? "4+ words" : "1-3 words"; // short set phrases may also be in training
  for (const key of ["all", lang, length]) { stats[key] ??= [0, 0]; stats[key][0] += ok; stats[key][1]++; }
  if (!ok) errors.push(`${lang}\t${row.label} -> ${top.label} (${top.p.toFixed(2)}; 2nd ${second.label} ${second.p.toFixed(2)})\t${row.text}`);
}
for (const [key, [hit, n]] of Object.entries(stats)) console.log(`${key.padEnd(8)} ${(100 * hit / n).toFixed(1)}%  (${hit}/${n})`);
if (process.argv.includes("--errors")) console.log(errors.join("\n"));
