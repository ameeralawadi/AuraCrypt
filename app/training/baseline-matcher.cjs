// Scores the current keyword matcher on the held-out test set, for comparison with the trained model.
const fs = require("node:fs");
const path = require("node:path");
const { matchGuides, smallTalk } = require("../assistant-service.cjs");
const rows = fs.readFileSync(path.join(__dirname, "testset.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
const CHAT = new Set(["greeting", "how_are_you", "who_are_you", "thanks", "bye", "ack", "compliment", "frustration"]);
const arabic = /[؀-ۿ]/;
const score = { all: [0, 0], en: [0, 0], ar: [0, 0] };
for (const row of rows) {
  let ok;
  if (CHAT.has(row.label)) ok = Boolean(smallTalk(row.text)); // generous: any small-talk reply counts
  else if (row.label === "off_topic" || row.label === "unsafe") ok = matchGuides(row.text).best.id === "general_help"; // generous: the fallback counts
  else ok = matchGuides(row.text).best.id === row.label;
  for (const key of ["all", arabic.test(row.text) ? "ar" : "en"]) { score[key][0] += ok; score[key][1]++; }
}
for (const [key, [hit, total]] of Object.entries(score)) console.log(`keyword matcher ${key.padEnd(3)} ${(100 * hit / total).toFixed(1)}% (${hit}/${total})`);
