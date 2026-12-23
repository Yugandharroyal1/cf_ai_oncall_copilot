# Prompt history

AI-assisted coding was used to build this project (Claude). Below are the prompts I used,
in order, plus the runtime prompts the app sends to Llama 3.3.

## Development prompts

> Replace or extend this section with your exact prompts and notes before submitting.

1. "Help me design an AI-powered app on Cloudflare for an SRE role that uses Llama 3.3 on Workers AI,
   Workflows or Durable Objects for coordination, a chat UI on Pages, and memory/state."
2. "Build an On-Call Copilot: a Workflow that classifies an alert, selects a runbook, drafts a triage
   plan, and saves it to a per-incident Durable Object; plus a chat endpoint that uses the stored
   history as memory."
3. "Write a small runbook library for DNS, TLS, HTTP 5xx, latency, BGP and host resource incidents."
4. "Create a simple dark chat UI served as static assets with triage, chat, load and clear actions."
5. "Write a README explaining the architecture, how each requirement is met, and how to run and deploy."

## Runtime prompts (sent to the model by the app)

**System prompt (chat and plan drafting):** see `SYSTEM_PROMPT` in `src/index.js`.

**Classifier prompt (Workflow step 1):** asks the model to return JSON with
`category` (one of the runbook keys), `severity` (sev1/sev2/sev3) and a one-sentence `summary`.
The Worker validates the JSON and falls back to `general / sev3` if parsing fails.
