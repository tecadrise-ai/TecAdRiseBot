# TecAdRiseBot test pyramid

Goal: catch host bugs cheaply, then prove agents and tools behave, then use real traces for evals. Most tests stay at the bottom. Paid model runs stay at the top and stay few.

```
        4. Evals          real model, traces → cases, slow, rare
       3. E2E             real window, only flows that break in UI
      2. Integration      sql.js + MCP in-process, fake BYOK, no network
     1. Unit              node:test, fake clocks, no Electron window
```

Run `npm test` on every change. Layers 2–4 are added when the layer below is stable, not all at once.

---

## 1. Unit

**What:** Pure functions and the workflow engine. No window, no `secrets.bin`, no live LLM.

**Today:** `node:test` in `tests/unity-tests/`. Engine, BYOK helpers, usage, MCP search, redact/cap for traces, host checks.

**Rule:** If it is an `if` in `src/lib` or `engine.ts`, it gets a unit test. Fake the model. Assert the result, not the implementation.

---

## 2. Integration

**What:** One agent turn through the host with a **fake** OpenAI-compatible server (scripted `tool_calls` and usage). Database is a temp sql.js file. Host MCP and `step_done` run in-process.

**Not:** Cursor SDK, OpenRouter, Playwright, the packaged exe.

**Rule:** The fake server is the stand-in for every BYOK provider. Real keys never appear in CI.

*Not built yet.*

---

## 3. E2E

**What:** A few Playwright (or equivalent) paths against `npm run dev`: send chat, open Settings → Computer, start a tiny step workflow.

**Rule:** Only what unit and integration cannot see (layout, IPC, “Open traces folder”). One digit of tests, not a catalogue of clicks.

*Not built yet.*

---

## 4. Evals

**What:** Replay or grade **real** runs from each agent’s workspace traces (`workspaces\<agentId>\trace\` and, later, per-turn JSONL). Owner pass/fail, gate failures, and tool trajectories become cases. A live model is optional and last.

**Rule:** A case is a JSONL (or TSV) row with input, expected tools or `done_when`, and a label. Harvest from a failure; do not invent 200 cases up front. Deterministic checks first; an LLM judge only when a check cannot be written.

*Not built yet. Step-mode JSONL is the first harvest source.*

---

## Out of scope (on purpose)

- Load tests
- 100% coverage gates
- Langfuse / OpenTelemetry / a second trace product
- Tracing or evals as a second product (LangSmith, OTel)
- Testing the Cursor sandbox internals we cannot see

---

## Traces (support, not a layer)

Traces exist so layer 4 has evidence and so a human can open one file after a bad run.

| File | When |
| --- | --- |
| App data `workspaces\<agentId>\trace\<date>\<workflow runId>\` | Step workflow: START / ATTEMPT / END |
| App data `workspaces\<agentId>\trace\<date>\<messageId>\` | Chat/BYOK turn: START / LLM / TOOL / END |

Same rules on every line: `trace_schema_version`, redact secrets, cap fields, 30-day retention.

---

## Order of work

1. Keep growing layer 1 on every PR (`npm test` must stay green).
2. Fake BYOK + one in-process step-workflow integration test.
3. Per-turn JSONL is in each agent `trace` folder (same as steps).
4. One eval case taken from a real failing JSONL.
5. A handful of E2E tests only after 2–4 are useful.
