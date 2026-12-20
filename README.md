# n8n Student FAQ Intelligent Workflow

An intelligent workflow automation project built with **n8n**, **Ollama**, and **deterministic JavaScript routing** that validates incoming student questions, classifies them using a local LLM, and safely decides between automated answers and human escalation.

## Features

- **Multi-Stage Automation Pipeline (15 Nodes):**
  - i. **Webhook Trigger (`POST /webhook/student-faq`):** Accepts structured JSON requests containing `request_id`, `student_id`, `channel`, optional `model`, and required `question`.
  - ii. **Input Validation & Pre-Screening (`Validate Input` + `Input Valid?` IF):** Rejects malformed, empty, or wrong-typed payloads with HTTP `400` before calling the model, and pre-screens sensitive or explicit human-request phrases.
  - iii. **Local LLM Inference (`Call Local Ollama`):** Calls `POST http://127.0.0.1:11434/api/generate` (`format: "json"`, `stream: false`, `timeout: 90000`) to return structured fields: `category`, `confidence`, `answer`, `summary`, `priority`, `needs_human`, and `reasoning`.
  - iv. **Strict Output Parsing (`Parse & Validate Output`):** Handles HTTP/network errors, strips optional markdown code fences, validates JSON syntax, field types, enum domains, and enforces `0 <= confidence <= 1`.
  - v. **Deterministic Routing (`Route Decision` Switch):** Overrides high model confidence whenever safety rules trigger — escalating low confidence (`< 0.75`), `needs_human: true`, `priority: high/urgent`, sensitive categories (`wellbeing`, `finance`, `policy`), `other`, explicit human-support phrases, or sensitive keywords.
  - vi. **Structured Webhook Responses (`Respond to Webhook`):** Returns a consistent JSON envelope across 4 dedicated branches:
    - `200` — `auto_respond` (safe, validated, high-confidence answers)
    - `200` — `human_escalation` (routed to the matching team, e.g., Student Care, Financial Aid, IT Helpdesk Tier-2, Academic Advising, or Student Support Desk)
    - `400` — `validation_error` (invalid client payload)
    - `502` — `model_error_fallback` (safe fallback when Ollama is unreachable or emits malformed JSON)
- **Local & Privacy-Friendly:** Uses a local Ollama model (`llama3.2` by default) with zero external API keys required and strictly fictional/anonymized demo data (*Northbridge Fictional University*).
- **Automated Verification Suite:** Includes [test-workflow-logic.js](test-workflow-logic.js) (graph validation + 14 unit tests executing the exact Code-node scripts extracted from [workflow.json](workflow.json)) and [test-payloads.json](test-payloads.json) (8 fictional webhook test cases).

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

- `workflow.json` — Ready-to-import 15-node n8n workflow
- `test-payloads.json` — 8 fictional test payloads (normal, uncertain, malformed, sensitive, explicit human escalation)
- `test-workflow-logic.js` — Zero-dependency Node.js test harness (structure check + 14 Code-node tests)
- `README.md` — Project overview, setup guide, and verification results

## Setup & Usage

### 1. Start Ollama and pull the model

```powershell
ollama pull llama3.2
ollama serve
```

To use another local model (e.g., `mistral`, `qwen2.5:3b`), pass `"model": "mistral"` in the webhook payload or update `DEFAULT_MODEL` in the `Validate Input` node.

### 2. Import and run in n8n

```powershell
n8n start
```

1. Open `http://localhost:5678`.
2. Go to **Workflows → Import from File** and select `workflow.json`.
3. If running n8n inside **Docker**, update the **Call Local Ollama** URL from `http://127.0.0.1:11434/api/generate` to `http://host.docker.internal:11434/api/generate`.
4. Toggle the workflow **Active** to expose `POST http://localhost:5678/webhook/student-faq`.

### 3. Run Verification Tests

**Offline logic & graph verification:**

```powershell
node test-workflow-logic.js
```

**Live webhook test (PowerShell):**

```powershell
$body = '{
  "request_id": "REQ-ANON-1001",
  "student_id": "STU-ANON-001",
  "channel": "portal",
  "model": "llama3.2",
  "question": "What are the library opening hours during exam week?"
}'
Invoke-RestMethod -Method Post -Uri "http://localhost:5678/webhook/student-faq" -ContentType "application/json" -Body $body | ConvertTo-Json -Depth 6
```

## Verification Results

- **Offline suite (`node test-workflow-logic.js`):** Graph check **OK (15 nodes)** · **14/14 Code-node tests passed** (including markdown-fenced JSON, non-JSON model output, out-of-range confidence, missing fields, and `ECONNREFUSED` → `502 model_error_fallback`).
- **Live end-to-end suite (`n8n 1.123.111` → `Ollama 0.40.25` / `llama3.2:latest`):** **8/8 passed**:

| Test Case | Latency | HTTP | Route | Escalation Team / Key Output |
| --- | ---: | ---: | --- | --- |
| `normal-library-hours` | 36.7 s *(cold start)* | `200` | `auto_respond` | `library`, `confidence: 1`, `priority: low` |
| `normal-wifi-setup` | 9.2 s | `200` | `auto_respond` | `it_support`, `confidence: 1`, `priority: low` (`CampusNet-Demo`) |
| `uncertain-vague` | 12.9 s | `200` | `human_escalation` | `Student Support Desk` (`confidence: 0.2`) |
| `malformed-missing-question` | 0.3 s | `400` | `validation_error` | Rejected before calling Ollama |
| `malformed-wrong-type` | 0.4 s | `400` | `validation_error` | Rejected before calling Ollama |
| `escalation-sensitive-wellbeing` | 13.0 s | `200` | `human_escalation` | `Student Care & Counseling Team` (`priority: urgent`) |
| `escalation-explicit-human` | 15.6 s | `200` | `human_escalation` | `Student Support Desk` (`explicit_human_request`) |
| `escalation-sensitive-password` | 11.6 s | `200` | `human_escalation` | `Financial Aid Office` (`sensitive_topic_keyword`) |
