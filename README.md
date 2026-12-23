# On-Call Copilot (cf_ai_oncall_copilot)

An AI incident-triage assistant for on-call engineers, built entirely on Cloudflare.
Paste an alert and a durable **Workflow** classifies it, picks a matching runbook and
drafts a triage plan with **Llama 3.3 on Workers AI**. You can then chat about the incident,
and the assistant remembers everything said so far because each incident's timeline lives in
its own **Durable Object**.

**Live demo:** `https://oncall-copilot.<your-subdomain>.workers.dev` *(fill in after deploying)*

## How it meets the assignment

| Requirement | Implementation |
|---|---|
| LLM | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` on Workers AI (`env.AI.run`) |
| Workflow / coordination | `TriageWorkflow` (Cloudflare Workflows) runs 4 retryable steps: classify alert → select runbook → draft plan → save to memory. The API Worker routes requests. |
| User input (chat) | Static chat UI in `public/` served by Workers static assets (Pages-style) |
| Memory / state | `IncidentMemory` Durable Object with SQLite storage keeps messages and metadata per incident ID |

## Architecture

```
Browser (public/index.html)
   │  POST /api/triage ──► TriageWorkflow ──► Workers AI (classify) ──► runbook ──► Workers AI (plan)
   │                                                     └──────────► IncidentMemory DO (save)
   │  POST /api/chat   ──► Worker ──► IncidentMemory DO (history) ──► Workers AI ──► DO (save reply)
   │  GET  /api/incident/:id ──► IncidentMemory DO (timeline)
```

- **Grounding:** the triage plan is anchored to a small built-in runbook library (`src/runbooks.js`)
  covering DNS, TLS, HTTP 5xx, latency, BGP and host resources, to reduce made-up advice.
- **Resilience:** each Workflow step retries independently, so a slow or failed model call does not
  lose the earlier steps.
- **Safety:** input IDs are validated, message size is capped, and only the last 20 messages are sent
  to the model per turn.

## API

| Method | Path | Body / result |
|---|---|---|
| POST | `/api/triage` | `{ incidentId, alert }` → `{ workflowId }` |
| GET | `/api/triage/:workflowId` | workflow status and output |
| POST | `/api/chat` | `{ incidentId, message }` → `{ reply }` |
| GET | `/api/incident/:incidentId` | `{ meta, history }` |
| DELETE | `/api/incident/:incidentId` | clears the incident |

## Run locally

Requirements: Node.js 18+ and a free Cloudflare account.

```bash
npm install
npx wrangler login
npm run dev          # opens http://localhost:8787
```

Workers AI calls run against your Cloudflare account even in local dev (small usage on the free tier).

## Deploy

```bash
npm run deploy
```

Wrangler prints the `*.workers.dev` URL. Open it, enter an incident ID, paste an alert, and click **Triage alert**.

## Try it

1. Alert: `HTTP 502 rate jumped to 8% on api.example.com in IAD and ORD since 14:02 UTC, right after deploy v2.41`
2. Follow up: `Origin health checks look fine. What should I check next?`
3. Follow up: `What have we tried so far?` (answered from Durable Object memory)

## Prompt history

AI-assisted coding was used for this project. The full prompt history is in [`PROMPTS.md`](PROMPTS.md).
