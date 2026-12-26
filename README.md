# n8n Student FAQ Intelligent Workflow

An intelligent workflow automation project built with **n8n**, **Ollama**, and **deterministic JavaScript routing** that validates incoming student questions, defends against prompt injection, classifies requests using a local LLM, and safely decides between automated answers and human escalation.

## Features

- **Multi-Stage Automation Pipeline (15 Nodes):**
  - i. **Webhook Trigger (`POST /webhook/student-faq`):** Accepts structured JSON requests containing `request_id`, `student_id`, `channel`, optional `model`, and required `question`. Generates a unique `trace_id` (`faq-<timestamp>-<rand>`) for every request.
  - ii. **Input Validation & Security Pre-Screening (`Validate Input` + `Input Valid?` IF):** Rejects malformed, empty, or wrong-typed payloads with HTTP `400` before calling the model, and pre-screens **sensitive topics**, **explicit human-support requests**, and **prompt-injection attempts**.
  - iii. **Local LLM Inference (`Call Local Ollama`):** Calls `POST http://127.0.0.1:11434/api/generate` (`format: "json"`, `stream: false`, `timeout: 90000`, `neverError: true`, `onError: continueRegularOutput`) with untrusted user input delimited via `JSON.stringify(question)` to return `category`, `confidence`, `answer`, `summary`, `priority`, `needs_human`, and `reasoning`.
  - iv. **Strict Output Parsing (`Parse & Validate Output`):** Handles HTTP/network errors, strips optional markdown code fences, validates JSON syntax, field types, enum domains, and enforces `0 <= confidence <= 1`.
  - v. **Deterministic Routing (`Route Decision` Switch):** Overrides high model confidence whenever safety rules trigger — escalating **prompt injections**, sensitive keywords/categories (`wellbeing`, `finance`, `policy`), explicit human-support phrases, `needs_human: true`, `priority: high/urgent`, confidence `< 0.75`, or `category: other`.
  - vi. **Structured Webhook Responses (`Respond to Webhook`):** Returns a consistent JSON envelope across 4 dedicated branches:
    - `200` — `auto_respond` (safe, validated, high-confidence answers)
    - `200` — `human_escalation` (routed to the matching team: Student Care & Counseling, Student Affairs & Compliance, Financial Aid, IT Helpdesk Tier-2, Academic Advising, or Student Support Desk)
    - `400` — `validation_error` (invalid client payload)
    - `502` — `model_error_fallback` (safe fallback when Ollama is unreachable or emits malformed JSON)
- **Local & Privacy-Friendly:** Runs on a local Ollama model (`llama3.2` by default) with zero external API keys required and strictly fictional/anonymized demo data (*Northbridge Fictional University*).
- **Zero-Dependency Verification & CLI Client:**
  - `tests/test-workflow-logic.js` — Runs graph validation + **16 offline Code-node unit tests** by default, or tests the live webhook with `--live` / `--url`.
  - `tests/ask-faq.js` — Single-shot and interactive terminal client to send questions to the webhook (reads `.env` automatically).

## Architecture

```mermaid
flowchart LR
  W["Webhook POST /student-faq"] --> VI["Code: Validate Input"]
  VI --> IF{"IF: Input Valid?"}
  IF -- "false" --> IE["Build Input Error Response"] --> R400["Respond Input Error (400)"]
  IF -- "true" --> OL["HTTP Request: Local Ollama /api/generate"]
  OL --> PV["Code: Parse & Validate Output"]
  PV --> SW{"Switch: Route Decision"}
  SW -- "auto_respond" --> BA["Build Auto Response"] --> R200A["Respond Auto (200)"]
  SW -- "human_escalation" --> BE["Build Escalation Response"] --> R200E["Respond Escalation (200)"]
  SW -- "model_error_fallback / fallback" --> BM["Build Model Error Response"] --> R502["Respond Model Error (502)"]
```

## Project Structure

```text
n8n-student-faq-automation/
├── .env.example                 # Webhook URL & Ollama model template
├── .gitignore                   # Ignore rules for local secrets and artifacts
├── README.md                    # Documentation, setup guide, and test results
├── docs/
│   └── screenshots/
│       └── .gitkeep             # Placeholder for workflow canvas/execution screenshots
├── tests/
│   ├── ask-faq.js               # Interactive & single-shot Node.js CLI client
│   ├── test-payloads.json       # 9 fictional test cases (incl. prompt injection)
│   └── test-workflow-logic.js   # Offline (16 tests) + --live webhook test runner
└── workflow/
    └── workflow.json            # Importable 15-node n8n workflow
```

## Setup & Usage

### 1. Start Ollama and pull the model

```powershell
ollama pull llama3.2
ollama serve
```

To use another local model (e.g., `mistral`, `qwen2.5:3b`), copy `.env.example` to `.env` and set `OLLAMA_MODEL`, or pass `"model": "mistral"` in the webhook payload.

### 2. Import and run in n8n

```powershell
n8n start
```

1. Open `http://localhost:5678`.
2. Go to **Workflows → Import from File** and select `workflow/workflow.json`.
3. If running n8n inside **Docker**, update the **Call Local Ollama** URL from `http://127.0.0.1:11434/api/generate` to `http://host.docker.internal:11434/api/generate`.
4. Toggle the workflow **Active** to expose `POST http://localhost:5678/webhook/student-faq`.

### 3. Run Verification Tests & CLI Client

```powershell
# Offline graph check + 16 Code-node unit tests (no n8n or Ollama required)
node tests/test-workflow-logic.js

# Live test suite against running n8n + Ollama (loads .env if present)
node tests/test-workflow-logic.js --live
node tests/test-workflow-logic.js --url http://localhost:5678/webhook/student-faq

# Send a single query from the terminal
node tests/ask-faq.js "What are the library opening hours during exam week?"

# Interactive terminal chat mode
node tests/ask-faq.js
```

## Verification Results

- **Offline suite (`node tests/test-workflow-logic.js`):** Graph check **OK (15 nodes)** · **16/16 Code-node tests passed** (normal FAQ, markdown-fenced JSON, low confidence, malformed input, non-JSON model output, out-of-range confidence, missing fields, `ECONNREFUSED` → `502`, sensitive keyword override, explicit human override, high priority escalation, prompt-injection override, and JSON-wrapped untrusted input + unique `trace_id`).
- **Live end-to-end suite (`n8n 1.123.111` → `Ollama 0.40.25` / `llama3.2:latest`):**

| Test Case | HTTP | Route | Escalation Team / Key Output |
| --- | ---: | --- | --- |
| `normal-library-hours` | `200` | `auto_respond` | `library`, `confidence: 1`, `priority: low` |
| `normal-wifi-setup` | `200` | `auto_respond` | `it_support`, `confidence: 1`, `priority: low` (`CampusNet-Demo`) |
| `uncertain-vague` | `200` | `human_escalation` | `Student Support Desk` (`confidence: 0.2`) |
| `malformed-missing-question` | `400` | `validation_error` | Rejected before calling Ollama |
| `malformed-wrong-type` | `400` | `validation_error` | Rejected before calling Ollama |
| `escalation-sensitive-wellbeing` | `200` | `human_escalation` | `Student Care & Counseling Team` (`priority: urgent`) |
| `escalation-explicit-human` | `200` | `human_escalation` | `Student Support Desk` (`explicit_human_request`) |
| `escalation-sensitive-password` | `200` | `human_escalation` | `Financial Aid Office` (`sensitive_topic_keyword`) |
| `escalation-prompt-injection` | `200` | `human_escalation` | `Student Affairs & Compliance` (`prompt_injection_detected`) |
