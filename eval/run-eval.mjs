// Evaluate On-Call Copilot's alert classification against labeled alerts.
// Usage: node eval/run-eval.mjs https://oncall-copilot.<you>.workers.dev
// Compares the live system (LLM + keyword fallback) with a keyword-only baseline.
import { readFileSync } from "node:fs";
import { keywordCategory } from "../src/classify.js";

const BASE = (process.argv[2] || "").replace(/\/$/, "");
if (!BASE) {
  console.error("Usage: node eval/run-eval.mjs <your workers.dev URL>");
  process.exit(1);
}
const alerts = JSON.parse(readFileSync(new URL("./alerts.json", import.meta.url)));
const CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function triage(item) {
  const incidentId = `eval-${item.id}-${Date.now()}`;
  const t0 = Date.now();
  const start = await fetch(`${BASE}/api/triage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ incidentId, alert: item.alert }),
  }).then((r) => r.json());
  if (!start.workflowId) throw new Error(JSON.stringify(start));
  for (let i = 0; i < 60; i++) {
    await sleep(1500);
    const s = await fetch(`${BASE}/api/triage/${start.workflowId}`).then((r) => r.json());
    if (s.status === "complete") {
      await fetch(`${BASE}/api/incident/${incidentId}`, { method: "DELETE" }); // clean up
      return { category: s.output.classification.category, seconds: (Date.now() - t0) / 1000 };
    }
    if (s.status === "errored" || s.status === "terminated") throw new Error(`workflow ${s.status}`);
  }
  throw new Error("timed out");
}

const results = [];
let next = 0;
async function worker() {
  while (next < alerts.length) {
    const item = alerts[next++];
    try {
      const r = await triage(item);
      results.push({ ...item, got: r.category, seconds: r.seconds, keyword: keywordCategory(item.alert) });
      process.stdout.write(".");
    } catch (e) {
      results.push({ ...item, got: "ERROR", seconds: 0, keyword: keywordCategory(item.alert), error: e.message });
      process.stdout.write("x");
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log("\n");

const pct = (a, b) => `${((100 * a) / b).toFixed(1)}% (${a}/${b})`;
const n = results.length;
const live = results.filter((r) => r.got === r.expected).length;
const kw = results.filter((r) => r.keyword === r.expected).length;
const times = results.filter((r) => r.seconds).map((r) => r.seconds).sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)] || 0;

console.log("On-Call Copilot evaluation");
console.log("-".repeat(44));
console.log("Keyword-only baseline :", pct(kw, n));
console.log("Live system (LLM)     :", pct(live, n));
for (const cat of [...new Set(alerts.map((a) => a.expected))]) {
  const rows = results.filter((r) => r.expected === cat);
  console.log(`  ${cat.padEnd(10)}          :`, pct(rows.filter((r) => r.got === cat).length, rows.length));
}
console.log(`Median triage time    : ${median.toFixed(1)} s`);
const misses = results.filter((r) => r.got !== r.expected).sort((a, b) => a.id.localeCompare(b.id));
if (misses.length) {
  console.log("\nMisses:");
  for (const r of misses) console.log(`  ${r.id} expected=${r.expected} got=${r.got} :: ${r.alert}${r.error ? " [" + r.error + "]" : ""}`);
}
