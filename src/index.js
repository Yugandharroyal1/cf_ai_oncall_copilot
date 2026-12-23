import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";
import { RUNBOOKS, CATEGORIES } from "./runbooks.js";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_HISTORY = 20; // messages sent to the LLM per turn

const SYSTEM_PROMPT = `You are On-Call Copilot, a calm, precise assistant for site reliability engineers.
Help the engineer triage the current incident.
- Be concise. Prefer numbered steps and concrete commands (dig, openssl, curl, ss, top, journalctl).
- Ground answers in the incident timeline and runbook provided. Say when you are unsure.
- Never invent metrics or log lines. Ask for the data you need.
- Recommend safe mitigations first (rollback, drain, failover) before risky changes.`;

// ---------------------------------------------------------------------------
// Memory / state: one Durable Object per incident (SQLite-backed storage)
// ---------------------------------------------------------------------------
export class IncidentMemory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        ts INTEGER NOT NULL
      )`);
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`);
    });
  }

  async addMessage(role, content) {
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (role, content, ts) VALUES (?, ?, ?)",
      role, content, Date.now()
    );
  }

  async getHistory(limit = 200) {
    const rows = this.ctx.storage.sql
      .exec("SELECT role, content, ts FROM messages ORDER BY id DESC LIMIT ?", limit)
      .toArray();
    return rows.reverse();
  }

  async setMeta(key, value) {
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key, JSON.stringify(value)
    );
  }

  async getMeta() {
    const rows = this.ctx.storage.sql.exec("SELECT key, value FROM meta").toArray();
    return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  }

  async reset() {
    this.ctx.storage.sql.exec("DELETE FROM messages");
    this.ctx.storage.sql.exec("DELETE FROM meta");
  }
}

// ---------------------------------------------------------------------------
// Workflow / coordination: durable multi-step triage of a new alert
//   1. classify the alert   2. pick a runbook   3. draft a plan   4. save to memory
// Each step is retried independently by Cloudflare Workflows if it fails.
// ---------------------------------------------------------------------------
export class TriageWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const { incidentId, alert } = event.payload;

    const classification = await step.do("classify alert", async () => {
      const res = await this.env.AI.run(MODEL, {
        messages: [
          {
            role: "system",
            content: `Classify the alert into exactly one category from: ${CATEGORIES.join(", ")}.
Also rate severity as one of: sev1, sev2, sev3.
Reply with JSON only, like {"category":"dns","severity":"sev2","summary":"one sentence"}.`,
          },
          { role: "user", content: alert },
        ],
        max_tokens: 200,
      });
      return parseClassification(res.response, alert);
    });

    const runbook = await step.do("select runbook", async () => {
      return RUNBOOKS[classification.category] || RUNBOOKS.general;
    });

    const plan = await step.do("draft triage plan", async () => {
      const res = await this.env.AI.run(MODEL, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `New alert:\n${alert}\n\nCategory: ${classification.category}, severity: ${classification.severity}.
Runbook "${runbook.title}":\n${runbook.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}

Write a short triage plan: likely causes, the first 3 to 5 checks with exact commands, and a safe mitigation.`,
          },
        ],
        max_tokens: 700,
      });
      return res.response;
    });

    await step.do("save to incident memory", async () => {
      const stub = this.env.INCIDENT.get(this.env.INCIDENT.idFromName(incidentId));
      await stub.setMeta("classification", classification);
      await stub.setMeta("runbook", runbook.title);
      await stub.addMessage("user", `ALERT: ${alert}`);
      await stub.addMessage(
        "assistant",
        `**Triage (${classification.severity}, ${classification.category})** - ${classification.summary}\n\n${plan}`
      );
    });

    return { incidentId, classification, runbook: runbook.title, plan };
  }
}

// Keyword backup, used when the model reply can't be parsed or picks "general".
const KEYWORDS = [
  ["dns", /\b(dns|nxdomain|servfail|resolv\w*|nameserver|dig)\b/i],
  ["tls", /\b(tls|ssl|cert\w*|handshake|https? ?error 52[56])\b/i],
  ["http_5xx", /\b(5\d\d|5xx|internal server error|bad gateway|gateway timeout|service unavailable)\b/i],
  ["latency", /\b(latency|slow|p9\d|response time|timeouts?)\b/i],
  ["bgp", /\b(bgp|route leak|prefix|asn|peering)\b/i],
  ["resource", /\b(cpu|memory|oom|disk|load average|throttl\w*)\b/i],
];

export function keywordCategory(alert) {
  for (const [cat, re] of KEYWORDS) if (re.test(alert)) return cat;
  return "general";
}

export function parseClassification(response, alert = "") {
  const fallback = { category: keywordCategory(alert), severity: "sev3", summary: "Classified by keyword rules." };
  try {
    // Workers AI may return the JSON already parsed as an object, or as text.
    let obj = response;
    if (typeof response !== "object" || response === null) {
      const text = String(response);
      const match = text.match(/\{[\s\S]*\}/);
      obj = JSON.parse(match ? match[0] : text);
    }
    let category = CATEGORIES.includes(obj.category) ? obj.category : "general";
    if (category === "general") category = keywordCategory(alert);
    return {
      category,
      severity: ["sev1", "sev2", "sev3"].includes(obj.severity) ? obj.severity : "sev3",
      summary: String(obj.summary || fallback.summary).slice(0, 300),
    };
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// API Worker
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      // Start the triage workflow for a new alert
      if (url.pathname === "/api/triage" && request.method === "POST") {
        const { incidentId, alert } = await request.json();
        if (!validId(incidentId) || !alert) return json({ error: "incidentId and alert are required" }, 400);
        const instance = await env.TRIAGE.create({ params: { incidentId, alert: String(alert).slice(0, 4000) } });
        return json({ workflowId: instance.id });
      }

      // Poll workflow status
      if (url.pathname.startsWith("/api/triage/") && request.method === "GET") {
        const id = url.pathname.split("/").pop();
        const instance = await env.TRIAGE.get(id);
        return json(await instance.status());
      }

      // Chat with memory of the incident
      if (url.pathname === "/api/chat" && request.method === "POST") {
        const { incidentId, message } = await request.json();
        if (!validId(incidentId) || !message) return json({ error: "incidentId and message are required" }, 400);

        const stub = env.INCIDENT.get(env.INCIDENT.idFromName(incidentId));
        await stub.addMessage("user", String(message).slice(0, 4000));

        const [history, meta] = await Promise.all([stub.getHistory(MAX_HISTORY), stub.getMeta()]);
        const context = meta.classification
          ? `Incident context: category=${meta.classification.category}, severity=${meta.classification.severity}, runbook="${meta.runbook}".`
          : "No alert has been triaged yet for this incident.";

        const res = await env.AI.run(MODEL, {
          messages: [
            { role: "system", content: `${SYSTEM_PROMPT}\n${context}` },
            ...history.map((m) => ({ role: m.role, content: m.content })),
          ],
          max_tokens: 700,
        });

        const reply = res.response || "Sorry, I could not generate a response.";
        await stub.addMessage("assistant", reply);
        return json({ reply });
      }

      // Read incident timeline
      if (url.pathname.startsWith("/api/incident/") && request.method === "GET") {
        const incidentId = url.pathname.split("/").pop();
        if (!validId(incidentId)) return json({ error: "invalid incidentId" }, 400);
        const stub = env.INCIDENT.get(env.INCIDENT.idFromName(incidentId));
        const [history, meta] = await Promise.all([stub.getHistory(), stub.getMeta()]);
        return json({ incidentId, meta, history });
      }

      // Clear an incident
      if (url.pathname.startsWith("/api/incident/") && request.method === "DELETE") {
        const incidentId = url.pathname.split("/").pop();
        if (!validId(incidentId)) return json({ error: "invalid incidentId" }, 400);
        await env.INCIDENT.get(env.INCIDENT.idFromName(incidentId)).reset();
        return json({ ok: true });
      }

      // Everything else: the chat UI (static assets)
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return json({ error: "internal error", detail: String(err.message || err) }, 500);
    }
  },
};

function validId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
