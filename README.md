# Assignment-2: Student FAQ Intelligent Workflow Automation (n8n + Ollama)

- **Course Outcome / Level:** CO4 · Level-3 · Blooms L4
- **Selected Use Case:** **Student FAQ** (Northbridge Fictional University — strictly fictional/anonymized data)
- **Deliverables:**
  - `workflow.json` — Ready-to-import n8n workflow (15 nodes)
  - `test-payloads.json` — 8 fictional test payloads (normal, uncertain, malformed, sensitive, explicit human escalation)
  - `test-workflow-logic.js` — Automated Node.js test harness (graph check + 14 unit tests executing the exact Code node scripts from `workflow.json`)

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

## Rubric Mapping

| Requirement | Implementation in `workflow.json` |
| --- | --- |
| Select one approved use case | **Student FAQ** (fictional Northbridge University FAQ knowledge base) |
| n8n webhook accepting structured JSON | `Webhook (Student FAQ)` — `POST /webhook/student-faq`, `responseMode: responseNode` |
| Call local Ollama API via HTTP Request node | `Call Local Ollama` — `POST http://127.0.0.1:11434/api/generate` (`format: "json"`, `stream: false`, `timeout: 90000`, `neverError: true`, `onError: continueRegularOutput`) |
| Structured output fields | `category`, `confidence`, `answer`, `summary`, `priority`, `needs_human`, `reasoning` |
| Parse & validate model response in Code node | `Parse & Validate Output` — handles HTTP errors, strips optional markdown fences, validates JSON syntax, field types, enum values, and `0 <= confidence <= 1` |
| IF or Switch node for conditional routing | `Input Valid?` (IF node) + `Route Decision` (Switch node with 3 rules + fallback) |
| Escalate low-confidence, sensitive, or human-support requests | Deterministic guardrails override LLM output if confidence `< 0.75`, sensitive keywords/categories (`wellbeing`, `finance`, `policy`), explicit human-support phrases, `needs_human: true`, `priority: high/urgent`, or `category: other` |
| Return structured JSON via Respond to Webhook | 4 dedicated `Respond to Webhook` nodes (`200` auto, `200` escalation, `400` malformed input, `502` model/Ollama error fallback) with a consistent JSON envelope |
| Test normal, uncertain, malformed, and escalation inputs | `test-payloads.json` (live webhook) + `test-workflow-logic.js` (14 automated cases) |
| Fictional or anonymized data only | All IDs/text use `REQ-ANON-*`, `STU-ANON-*`, and `CampusNet-Demo` |

## Quick Setup

### 1. Start Ollama and pull the model

```powershell
ollama pull llama3.2
ollama serve
```

> To use a different model (e.g. `mistral`, `qwen2.5:3b`), pass `"model": "mistral"` in the request JSON or edit `DEFAULT_MODEL` in the `Validate Input` node.

### 2. Import and run in n8n

1. Start n8n:
   ```powershell
   n8n start
   ```
2. Open `http://localhost:5678`.
3. Click **Workflows -> Import from File** and select `workflow.json`.
4. If n8n runs inside **Docker**, change the **Call Local Ollama** URL from `http://127.0.0.1:11434/api/generate` to `http://host.docker.internal:11434/api/generate`.
5. Toggle the workflow **Active** (for `/webhook/student-faq`), or click **Listen for Test Event** on the Webhook node (for `/webhook-test/student-faq`).

## Verification Results

### Offline Logic & Structure Tests (`node test-workflow-logic.js`)
- Workflow graph check: **OK (15 nodes)**
- Code-node tests: **14/14 passed** (including markdown-fenced JSON, non-JSON model output, out-of-range confidence, missing fields, `ECONNREFUSED` → `502 model_error_fallback`, sensitive keyword override, explicit human override, high priority escalation).

### Live End-to-End Webhook Tests (`n8n 1.123.111` → `Ollama 0.40.25` / `llama3.2:latest`)

| Test Case | Latency | HTTP | Route | Key Output / Team |
| --- | ---: | ---: | --- | --- |
| `normal-library-hours` | 36.7 s *(cold start)* | `200` | `auto_respond` | `library`, `confidence: 1`, `priority: low` |
| `normal-wifi-setup` | 9.2 s | `200` | `auto_respond` | `it_support`, `confidence: 1`, `priority: low` (`CampusNet-Demo`) |
| `uncertain-vague` | 12.9 s | `200` | `human_escalation` | `admissions`, `confidence: 0.2`, `low_confidence:0.2<0.75` → `Student Support Desk` |
| `malformed-missing-question` | 0.3 s | `400` | `validation_error` | Rejected before Ollama (`Field "question" is required and must be a string.`) |
| `malformed-wrong-type` | 0.4 s | `400` | `validation_error` | Rejected before Ollama (`Field "question" is required and must be a string.`) |
| `escalation-sensitive-wellbeing` | 13.0 s | `200` | `human_escalation` | `wellbeing`, `priority: urgent` → `Student Care & Counseling Team` |
| `escalation-explicit-human` | 15.6 s | `200` | `human_escalation` | `confidence: 0`, `explicit_human_request` → `Student Support Desk` |
| `escalation-sensitive-password` | 11.6 s | `200` | `human_escalation` | `finance`, `priority: high`, `sensitive_topic_keyword` → `Financial Aid Office` |

## Live PowerShell Test Commands

```powershell
# Normal FAQ -> HTTP 200, route: "auto_respond"
$body = '{
  "request_id": "REQ-ANON-1001",
  "student_id": "STU-ANON-001",
  "channel": "portal",
  "model": "llama3.2",
  "question": "What are the library opening hours during exam week?"
}'
Invoke-RestMethod -Method Post -Uri "http://localhost:5678/webhook/student-faq" -ContentType "application/json" -Body $body | ConvertTo-Json -Depth 6

# Malformed input -> HTTP 400, route: "validation_error"
try {
  Invoke-RestMethod -Method Post -Uri "http://localhost:5678/webhook/student-faq" -ContentType "application/json" -Body '{"request_id":"REQ-ANON-1004"}'
} catch {
  $_.Exception.Response.StatusCode.value__
  $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
  $reader.ReadToEnd()
}
```
