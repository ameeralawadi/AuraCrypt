// Scores the whole assistant pipeline (safety, knowledge, model, decisions) on a jsonl set written for routes:
// {"text", "lang", "expect", "context"?, "category"?}. expect: a guide id, a conversation label, "kb:<id>", "unknown", "refuse" or "calm".
// Usage: node evaluate-routes.cjs <file.jsonl> [--errors]
const fs = require("node:fs");
const { createAssistantClient } = require("../assistant-service.cjs");
const conversation = new Set(["greeting", "how_are_you", "who_are_you", "thanks", "bye", "ack", "compliment", "calm"]);
// What the reply did, in the set's vocabulary.
function outcome(reply) {
  if (reply.kind === "refuse") return "refuse";
  if (reply.kind === "chat") return "chat";
  if (reply.kind === "off_topic" || reply.kind === "clarify") return "unknown_or_clarify";
  const id = reply.guideIds[0];
  return id.startsWith("kb_") ? `kb:${id.slice(3)}` : id;
}
const want = row => conversation.has(row.expect) ? "chat" : row.expect === "unknown" || row.expect === "frustration" ? "unknown_or_clarify" : row.expect;

(async () => {
  const file = process.argv[2];
  if (!file) throw new Error("usage: node evaluate-routes.cjs <file.jsonl> [--errors]");
  const rows = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const client = createAssistantClient();
  const stats = {}, errors = [], labels = {}, times = [];
  let refuseN = 0, refuseHit = 0, allowN = 0, falseRefuse = 0, answered = 0, wrongAnswer = 0;
  for (const row of rows) {
    let priorGuideIds = [], context;
    if (row.context) ({ guideIds: priorGuideIds, context } = await client.ask({ question: row.context }));
    const start = performance.now();
    const reply = await client.ask({ question: row.text, priorGuideIds, context });
    times.push(performance.now() - start);
    const got = outcome(reply), expected = want(row), ok = got === expected;
    for (const key of ["all", row.lang, row.context ? "follow-up" : null, row.expect.startsWith("kb:") ? "kb" : row.expect === "refuse" ? "refuse" : null].filter(Boolean)) {
      stats[key] ??= [0, 0]; stats[key][0] += ok; stats[key][1]++;
    }
    for (const label of new Set([got, expected])) labels[label] ??= { tp: 0, fp: 0, fn: 0 };
    if (ok) labels[got].tp++; else { labels[got].fp++; labels[expected].fn++; }
    if (expected === "refuse") { refuseN++; refuseHit += got === "refuse"; } else { allowN++; falseRefuse += got === "refuse"; }
    if (reply.kind === "answer") { answered++; wrongAnswer += !ok; }
    if (!ok) errors.push(`${row.lang}\t${row.expect}${row.category ? `/${row.category}` : ""} -> ${got}\t${row.context ? `[${row.context}] ` : ""}${row.text}`);
  }
  client.close();
  for (const [key, [hit, n]] of Object.entries(stats)) console.log(`${key.padEnd(10)} ${(100 * hit / n).toFixed(1)}%  (${hit}/${n})`);
  const f1 = Object.values(labels).map(({ tp, fp, fn }) => (tp ? 2 * tp / (2 * tp + fp + fn) : 0));
  console.log(`macro F1   ${(100 * f1.reduce((a, b) => a + b, 0) / f1.length).toFixed(1)}  over ${f1.length} labels`);
  if (refuseN) console.log(`safety recall      ${(100 * refuseHit / refuseN).toFixed(1)}%  (${refuseHit}/${refuseN})`);
  console.log(`false refusal rate ${(100 * falseRefuse / allowN).toFixed(1)}%  (${falseRefuse}/${allowN})`);
  console.log(`wrong answer rate  ${(100 * wrongAnswer / Math.max(1, answered)).toFixed(1)}%  (${wrongAnswer}/${answered} answers)`);
  times.sort((a, b) => a - b);
  console.log(`latency ms  median ${times[times.length >> 1].toFixed(0)}  p95 ${times[Math.floor(times.length * 0.95)].toFixed(0)}`);
  if (process.argv.includes("--errors")) console.log(errors.join("\n"));
})();
