# TecAdRiseBot test pyramid

Goal: catch host bugs cheaply, then prove agents and tools behave, then lock down secrets and auth, then use a real window and real traces. Most tests stay at the bottom. Paid model runs stay at the top and stay few.

```
          6. LLM evals     sample, label, binary checks; live model last
         5. Load           HTTP soak + parallel fake BYOK
        4. E2E             real window, only flows that break in UI
       3. Security         canaries, tokens, path jail, local HTTP
      2. Integration       fake BYOK + fake SDK + workflow pump, no live LLM
     1. Unit               node:test, fake clocks, no Electron window
```

`npm test` runs layers 1–3 (`tests/unity-tests/`, `tests/integration/`, `tests/security/`). Layer 4 is `npm run test:e2e` (needs a Vite build and opens a window). Layer 5 is `npm run test:load`. Layer 6 is `npm run evals:sample` / `evals:count` / `evals:run` / `evals:agree` (not `npm test`). All five test layers: `tests\run_all_tests.bat`.

---

## 1. Unit

**What:** Pure functions and the workflow engine. No window, no `secrets.bin`, no live LLM.

**Today:** `tests/unity-tests/*.test.ts`. Engine, checks, BYOK helpers, usage, MCP search, redact/cap, JSONL trace IO, host prompt.

**How:** `npm test` or `npm run test:unit` or `tests/unity-tests/run_unity_tests.bat`.

**Rule:** If it is an `if` in `src/lib` or `engine.ts`, it gets a unit test. Fake the model. Assert the result, not the implementation.

---

## 2. Integration

**What:** One host path with fakes only at the edges. Temp folder. No real keys and no internet.

**Today:** `tests/integration/*.test.ts`

| File | Covers |
| --- | --- |
| `byokTurn.test.ts` | `runByokCompletion` against a fake OpenAI-compatible HTTP server and a fake MCP |
| `sdkTurn.test.ts` | Cursor SDK path of `runAgentTurn` against `fakeCursorSdk` |
| `workflowRun.test.ts` | `startRun` / `pump` / `handleMcp` / `humanAction` with a scripted `runAgentTurn` |

**Not:** OpenRouter, Playwright, the packaged exe.

**How:** `npm run test:integration` or `tests/integration/run_integration_tests.bat`.

**Rule:** The fake LLM is the stand-in for every BYOK provider. The fake SDK is the stand-in for `@cursor/sdk`. Real keys never appear in CI.

---

## 3. Security

**What:** Secrets must not leak, every local MCP token must reject junk, workspace paths must stay in the agent folder, the control plane must not take a foreign Host/Origin.

**Today:** `tests/security/*.test.ts` (names start with `security:` so `--test-name-pattern "^security:"` can select them).

| File | Covers |
| --- | --- |
| `canaryLeak.test.ts` | BYOK + SDK + workflow; canaries must not appear in traces, UI, db messages, or console |
| `secretsPersist.test.ts` | no plaintext `secrets.bin` when OS encryption is unavailable |
| `repoScan.test.ts` | tracked files: no `.env` / `secrets.bin` / key material; no unexpected IPv4 |
| `tokenRoutes.test.ts` | host, GitHub, Fal, Zoho, run, and owner MCP: wrong/empty/short/other-agent token → `null` |
| `httpApi.test.ts` | DNS-rebinding Host, evil Origin, localhost Origin, `/api/settings` has no raw key |
| `runnerSelfApprove.test.ts` | runner cannot `review_verdict` / `fix_step` its own step |
| `workspacePath.test.ts` | path jail, junction escape, agent A cannot read B, `list_secret_names` is names only |
| `openExternal.test.ts` | `file:` / `javascript:` / UNC never go to `shell.openExternal`; `contextIsolation` |

**How:** `npm run test:security` or `tests/security/run_security_tests.bat`.

**Rule:** If a test finds a hole, do not weaken it. Fix the host, or leave `todo` with a one-line reason.

---

## 4. E2E

**What:** Playwright `_electron` launches the **built** app (`dist-electron/main.js`) with `TECADRISE_PROFILE=e2e` so data stays in `%APPDATA%\TecAdRiseBot-e2e`. No live model.

**Today:** `tests/e2e/app.test.ts` — three tests: window title, create/rename agent `E2E Demo` in the sidebar, Settings → API Keys saves a canary then shows it masked (raw `sk-` / `hf_` never in the page).

**How:** `npm run test:e2e` or `tests/e2e/run_e2e_tests.bat`. Not part of `npm test`.

**Rule:** Only what unit, integration, and security cannot see (layout, IPC, a real window). One digit of tests, not a catalogue of clicks.

---

## 5. Load

**What:** A short soak of the local HTTP control plane and parallel fake BYOK turns. Standard library only (`node:http`, `performance.now()`, `Promise.all`). No autocannon, k6, live model, or network beyond `127.0.0.1`.

**Today:** `tests/load/load.test.ts` — 200 GETs `/api/settings` at 20 concurrent (p95 < 200 ms); 10 parallel fake BYOK turns with unique answers and complete traces. Metrics: `tests/load/logs/load_<stamp>_metrics.json`.

**How:** `npm run test:load` or `tests/load/run_load_tests.bat`. Not part of `npm test`.

---

## 6. LLM evals

**What:** Error analysis first (Hamel Husain): sample **real** traces, label in plain words, count failure types, then write binary evals only for failures we have seen. A live model is optional and last.

**Today (step 1):** `tests/evals/sample_traces.mjs` writes `tests/evals/labels/sample_<stamp>.csv` (pass_fail / failure_note empty). `tests/evals/count_failures.mjs` prints labeled/pass/fail and a tag table. Labels and logs are gitignored (real chat text). No eval, judge prompt, or score in this step.

**How:** `npm run evals:sample`, `evals:count`, `evals:run`, `evals:agree`. Not part of `npm test` or `tests\run_all_tests.bat`. Unit tests: `evalsTools.test.ts`, `evalsChecks.test.ts`. Labels and logs are gitignored.

**Rule:** A case is a JSONL (or TSV) row with input, expected tools or `done_when`, and a label. Harvest from a failure; do not invent 200 cases up front. Deterministic checks first; an LLM judge only when a check cannot be written.

---

## Out of scope (on purpose)

- 100% coverage gates
- Langfuse / OpenTelemetry / a second trace product
- Tracing or evals as a second product (LangSmith, OTel)
- Testing the Cursor sandbox internals we cannot see

---

## Traces (support, not a layer)

Traces exist so layer 6 has evidence and so a human can open one file after a bad run.

| File | When |
| --- | --- |
| App data `workspaces\<agentId>\trace\<date>\<workflow runId>\` | Step workflow: START / ATTEMPT / END |
| App data `workspaces\<agentId>\trace\<date>\<messageId>\` | Chat/BYOK/SDK turn: START / LLM / TOOL / END |

Same rules on every line: `trace_schema_version`, redact secrets, cap fields, 30-day retention.

---

## Order of work

1. Layer 1 unit tests — in tree (`tests/unity-tests/`).
2. Layer 2 integration — in tree (fake BYOK, fake SDK, workflow pump).
3. Layer 3 security — in tree (`tests/security/`).
4. Layer 4 E2E — in tree (`tests/e2e/`, `npm run test:e2e`, not `npm test`).
5. Layer 5 load — in tree (`tests/load/`, `npm run test:load`, not `npm test`).
6. Layer 6 step 1 — sample and label real traces (`npm run evals:sample`). Binary evals after the labels exist.
7. Keep `npm test` green on every change.
