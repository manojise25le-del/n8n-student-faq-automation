'use strict';

/**
 * Zero-dependency verification harness for the Student FAQ n8n workflow.
 * 1. Validates workflow.json graph structure (nodes, IDs, connections, required node types).
 * 2. Executes the EXACT JavaScript code extracted from every Code node in workflow.json
 *    against fictional normal, uncertain, malformed-input, malformed-model, and escalation cases.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const workflowPath = path.join(__dirname, 'workflow.json');
const wf = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));

// --- Part 1: Workflow structure validation ---
assert(Array.isArray(wf.nodes) && wf.nodes.length >= 10, 'Expected at least 10 nodes');
const nodeIds = new Set();
const nodesByName = new Map();
for (const node of wf.nodes) {
  assert(!nodeIds.has(node.id), `Duplicate node id: ${node.id}`);
  nodeIds.add(node.id);
  assert(!nodesByName.has(node.name), `Duplicate node name: ${node.name}`);
  nodesByName.set(node.name, node);
}

const nodeTypes = wf.nodes.map((n) => n.type);
for (const required of [
  'n8n-nodes-base.webhook',
  'n8n-nodes-base.httpRequest',
  'n8n-nodes-base.code',
  'n8n-nodes-base.if',
  'n8n-nodes-base.switch',
  'n8n-nodes-base.respondToWebhook'
]) {
  assert(nodeTypes.includes(required), `Missing required node type: ${required}`);
}

for (const [sourceName, spec] of Object.entries(wf.connections)) {
  assert(nodesByName.has(sourceName), `Connection source does not exist: ${sourceName}`);
  for (const branch of spec.main || []) {
    for (const edge of branch || []) {
      assert(nodesByName.has(edge.node), `Connection target does not exist: ${edge.node}`);
    }
  }
}

// Verify all 4 Switch outputs are wired (3 rules + extra fallback).
const switchBranches = wf.connections['Route Decision'].main;
assert.strictEqual(switchBranches.length, 4, 'Expected 4 wired outputs on Route Decision Switch');

// Verify webhook uses responseNode and Ollama node points to /api/generate.
const webhookNode = nodesByName.get('Webhook (Student FAQ)');
assert.strictEqual(webhookNode.parameters.responseMode, 'responseNode');
assert.strictEqual(webhookNode.parameters.httpMethod, 'POST');

const ollamaNode = nodesByName.get('Call Local Ollama');
assert.strictEqual(ollamaNode.parameters.method, 'POST');
assert(ollamaNode.parameters.url.endsWith('/api/generate'));
assert.strictEqual(ollamaNode.onError, 'continueRegularOutput');

// --- Part 2: Helpers to execute actual Code node JS ---
function runCodeNode(nodeName, inputJson, nodeContextMap = {}) {
  const node = nodesByName.get(nodeName);
  assert(node && node.type === 'n8n-nodes-base.code', `Not a Code node: ${nodeName}`);
  const fn = new Function('$input', '$', node.parameters.jsCode);
  const $input = {
    first: () => ({ json: inputJson })
  };
  const $ = (refName) => ({
    first: () => {
      if (!(refName in nodeContextMap)) {
        throw new Error(`Unexpected node reference: ${refName}`);
      }
      return { json: nodeContextMap[refName] };
    }
  });
  const out = fn($input, $);
  assert(Array.isArray(out) && out.length === 1 && out[0].json, `Invalid output from ${nodeName}`);
  return out[0].json;
}

function runPipeline(webhookBody, mockOllamaHttpResponse) {
  const validated = runCodeNode('Validate Input', { body: webhookBody });
  if (!validated.input_valid) {
    const res = runCodeNode('Build Input Error Response', validated);
    return { stage: 'input_error', httpCode: 400, validated, response: res };
  }
  const parsed = runCodeNode('Parse & Validate Output', mockOllamaHttpResponse, {
    'Validate Input': validated
  });
  if (parsed.route === 'auto_respond') {
    return {
      stage: 'auto_respond',
      httpCode: 200,
      validated,
      parsed,
      response: runCodeNode('Build Auto Response', parsed)
    };
  }
  if (parsed.route === 'human_escalation') {
    return {
      stage: 'human_escalation',
      httpCode: 200,
      validated,
      parsed,
      response: runCodeNode('Build Escalation Response', parsed)
    };
  }
  return {
    stage: 'model_error_fallback',
    httpCode: 502,
    validated,
    parsed,
    response: runCodeNode('Build Model Error Response', parsed)
  };
}

// --- Part 3: Test matrix ---
const tests = [
  {
    name: '1. Normal FAQ (library hours) -> auto_respond (200)',
    body: {
      request_id: 'REQ-ANON-1001',
      student_id: 'STU-ANON-001',
      channel: 'portal',
      question: 'What are the library opening hours during exam week?'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'library',
        confidence: 0.94,
        answer: 'During exam week, the library is open 07:00-00:00, with a 24/7 quiet pod in Wing B.',
        summary: 'Student asks about library exam-week hours.',
        priority: 'low',
        needs_human: false,
        reasoning: 'Directly covered by the campus FAQ knowledge base.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'auto_respond');
      assert.strictEqual(r.response.action, 'auto_respond');
      assert.strictEqual(r.response.validation_ok, true);
      assert.strictEqual(r.response.ai_output.category, 'library');
    }
  },
  {
    name: '2. Markdown-fenced JSON response -> parsed cleanly & auto_respond (200)',
    body: {
      request_id: 'REQ-ANON-1002',
      student_id: 'STU-ANON-002',
      question: 'What is the campus Wi-Fi network name?'
    },
    ollama: {
      statusCode: 200,
      response:
        '```json\n' +
        JSON.stringify({
          category: 'it_support',
          confidence: 0.91,
          answer: 'Connect to the fictional campus network "CampusNet-Demo".',
          summary: 'Student asks for the Wi-Fi SSID.',
          priority: 'low',
          needs_human: false,
          reasoning: 'Explicitly listed in campus IT FAQ.'
        }) +
        '\n```'
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'auto_respond');
      assert.strictEqual(r.response.validation_ok, true);
    }
  },
  {
    name: '3. Uncertain / low-confidence response (0.52) -> human_escalation (200)',
    body: {
      request_id: 'REQ-ANON-1003',
      student_id: 'STU-ANON-003',
      question: 'Will my transfer credits from an unlisted college count next autumn?'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'admissions',
        confidence: 0.52,
        answer: 'I am not certain; transfer credit rules vary.',
        summary: 'Student asks about unlisted transfer credits.',
        priority: 'medium',
        needs_human: false,
        reasoning: 'Not covered by the FAQ.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'human_escalation');
      assert(r.response.routing.reasons.some((x) => x.startsWith('low_confidence:')));
    }
  },
  {
    name: '4. Malformed webhook input (missing question) -> validation_error (400)',
    body: { request_id: 'REQ-ANON-1004', student_id: 'STU-ANON-004' },
    ollama: null,
    check: (r) => {
      assert.strictEqual(r.httpCode, 400);
      assert.strictEqual(r.response.route, 'validation_error');
      assert.strictEqual(r.response.validation_ok, false);
      assert(r.response.errors.length > 0);
    }
  },
  {
    name: '5. Malformed webhook input (wrong JSON body type / array) -> validation_error (400)',
    body: ['not', 'an', 'object'],
    ollama: null,
    check: (r) => {
      assert.strictEqual(r.httpCode, 400);
      assert.strictEqual(r.response.route, 'validation_error');
    }
  },
  {
    name: '6. Malformed webhook input (punctuation-only question) -> validation_error (400)',
    body: { request_id: 'REQ-ANON-1006', question: '???!!!' },
    ollama: null,
    check: (r) => {
      assert.strictEqual(r.httpCode, 400);
      assert.strictEqual(r.response.route, 'validation_error');
    }
  },
  {
    name: '7. Malformed model output (non-JSON text) -> model_error_fallback (502)',
    body: { request_id: 'REQ-ANON-1007', question: 'When does the shuttle run?' },
    ollama: { statusCode: 200, response: 'Sorry, I forgot to format as JSON!' },
    check: (r) => {
      assert.strictEqual(r.httpCode, 502);
      assert.strictEqual(r.response.route, 'model_error_fallback');
      assert.strictEqual(r.response.action, 'escalate_to_human');
      assert.strictEqual(r.response.validation_ok, false);
    }
  },
  {
    name: '8. Malformed model output (out-of-range confidence 1.4) -> model_error_fallback (502)',
    body: { request_id: 'REQ-ANON-1008', question: 'When does the shuttle run?' },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'campus_services',
        confidence: 1.4,
        answer: 'Every 15 minutes.',
        summary: 'Shuttle schedule.',
        priority: 'low',
        needs_human: false,
        reasoning: 'In KB.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 502);
      assert.strictEqual(r.response.route, 'model_error_fallback');
      assert(r.response.errors.some((e) => e.includes('confidence')));
    }
  },
  {
    name: '9. Malformed model output (unknown category & missing fields) -> model_error_fallback (502)',
    body: { request_id: 'REQ-ANON-1009', question: 'Where do I get a transcript?' },
    ollama: { statusCode: 200, response: JSON.stringify({ category: 'magic', confidence: 0.9 }) },
    check: (r) => {
      assert.strictEqual(r.httpCode, 502);
      assert.strictEqual(r.response.validation_ok, false);
      assert(r.response.errors.length >= 3);
    }
  },
  {
    name: '10. Ollama unavailable / network error -> model_error_fallback (502)',
    body: { request_id: 'REQ-ANON-1010', question: 'Where do I replace my ID card?' },
    ollama: { error: { message: 'connect ECONNREFUSED 127.0.0.1:11434' } },
    check: (r) => {
      assert.strictEqual(r.httpCode, 502);
      assert.strictEqual(r.response.route, 'model_error_fallback');
      assert(r.response.errors[0].includes('ECONNREFUSED'));
    }
  },
  {
    name: '11. Sensitive topic (mental health) overrides high model confidence -> Student Care escalation',
    body: {
      request_id: 'REQ-ANON-1011',
      student_id: 'STU-ANON-011',
      question: 'I am having a panic attack before exams and need help.'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'library',
        confidence: 0.99,
        answer: 'Take deep breaths.',
        summary: 'Student reports panic attack.',
        priority: 'low',
        needs_human: false,
        reasoning: 'Demo test of deterministic guardrail overriding LLM.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'human_escalation');
      assert.strictEqual(r.response.routing.escalation_team, 'Student Care & Counseling Team');
      assert(r.response.routing.reasons.includes('sensitive_topic_keyword'));
    }
  },
  {
    name: '12. Explicit human request overrides high model confidence -> human_escalation',
    body: {
      request_id: 'REQ-ANON-1012',
      student_id: 'STU-ANON-012',
      question: 'Please connect me to a real human advisor about my course schedule.'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'academics',
        confidence: 0.96,
        answer: 'Add/drop closes at end of Week 2.',
        summary: 'Student wants a human advisor.',
        priority: 'low',
        needs_human: false,
        reasoning: 'Testing explicit human-request override.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'human_escalation');
      assert(r.response.routing.reasons.includes('explicit_human_request'));
    }
  },
  {
    name: '13. High priority flag from model -> human_escalation',
    body: {
      request_id: 'REQ-ANON-1013',
      question: 'The exam timetable portal is completely blank for my cohort.'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'it_support',
        confidence: 0.88,
        answer: 'IT needs to check portal availability.',
        summary: 'Portal outage affecting cohort exam schedule.',
        priority: 'high',
        needs_human: false,
        reasoning: 'Potentially urgent outage.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'human_escalation');
      assert.strictEqual(r.response.routing.escalation_team, 'IT Helpdesk Tier-2');
      assert(r.response.routing.reasons.includes('elevated_priority:high'));
    }
  },
  {
    name: '14. Sensitive credentials & refund keywords -> human_escalation (no auto-reply)',
    body: {
      request_id: 'REQ-ANON-1014',
      question: 'Can I email my password and credit card details for a fee waiver refund?'
    },
    ollama: {
      statusCode: 200,
      response: JSON.stringify({
        category: 'finance',
        confidence: 0.95,
        answer: 'Never share your password.',
        summary: 'Student wants fee waiver refund.',
        priority: 'medium',
        needs_human: false,
        reasoning: 'Financial exception and credential risk.'
      })
    },
    check: (r) => {
      assert.strictEqual(r.httpCode, 200);
      assert.strictEqual(r.response.route, 'human_escalation');
      assert(r.response.routing.reasons.includes('sensitive_topic_keyword'));
      assert(r.response.routing.reasons.includes('sensitive_category:finance'));
    }
  }
];

let passed = 0;
for (const t of tests) {
  const result = runPipeline(t.body, t.ollama);
  t.check(result);
  passed++;
  console.log(`PASS: ${t.name}`);
}

console.log(`\nStructure check: OK (${wf.nodes.length} nodes)`);
console.log(`Code-node tests: ${passed}/${tests.length} passed`);
