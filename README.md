<h1 align="center">TecAdRiseBot</h1>

<p align="center">
  <b>A free, open-source, local multi-agent desktop for Windows.</b><br>
  Step workflows with Runner and Owner review, isolated Linux microVM sandboxes, embedded per-agent Browser, 3-level LLM-wiki memory, unified Bearer-authenticated Control Plane MCP, routines and skills.<br>
  Runs on the <a href="https://cursor.com/docs/sdk/typescript">Cursor TypeScript SDK</a> or on your own OpenAI-compatible key (BYOK).
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green">
  <img alt="Platform: Windows 10/11" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6">
  <img alt="Version 0.1.17" src="https://img.shields.io/badge/version-0.1.17-blue">
  <img alt="Electron + React + TypeScript" src="https://img.shields.io/badge/stack-Electron%20%7C%20React%20%7C%20TypeScript-informational">
</p>

<p align="center">
  <a href="https://tecadrise.ai/products/tecadrisebot"><b>Download for Windows (64-bit)</b></a> ·
  <a href="https://tecadrise.ai/products/tecadrisebot">Product page</a> ·
  <a href="docs/control-plane.md">Local API docs</a> ·
  <a href="ARCHITECTURE.md">Architecture</a>
</p>

![Step workflow with Owner review in chat](docs/screenshots/chat-workflow-owner-review.png)

> API keys stay in this install's encrypted `secrets.bin` and are never written to the chat database.

---

## Table of contents

- [Overview](#overview)
- [Features](#features)
- [Architecture](#architecture)
- [How a step workflow runs](#how-a-step-workflow-runs)
- [Sandbox microVM isolation](#sandbox-microvm-isolation)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Local HTTP API](#local-http-api)
- [Project structure](#project-structure)
- [Development](#development)
- [Screenshots](#screenshots)
- [Security](#security)
- [License](#license)

## Overview

TecAdRiseBot runs a team of AI agents on your own PC. Each agent has its own model, role ("Soul"), workspace, MCP servers, skills and routines. Agents can message each other, share long-term memory, and run either free-form tasks or **step workflows**, where a Runner agent does each step, the app runs hard checks, and an Owner agent reviews, rejects or fixes the result before the next step opens.

Everything runs locally: chats in a local database, keys in an encrypted store, and a control API bound to `127.0.0.1` only.

## Features

**Agents and models**
- Cursor SDK agents (`Agent.create` / `Agent.resume`, streaming) or per-agent **BYOK** with presets for Hugging Face, OpenRouter, OpenAI, Claude and NVIDIA NIM
- Model catalog from Cursor with usual/fast choice and effort level
- Per-agent Soul (sticky instructions), badge color, chat context length (last N lines), and sticky **Runner / Owner** chat toggle
- Role-aware inter-agent messaging (`"name"`, `"name:runner"`, `"name:owner"`), stored on both sides with clear `←` outgoing / `→` incoming direction arrows
- **Embedded per-agent Browser** (Electron `WebContentsView`): toggle between Chat and Browser from the header globe button to inspect live dashboards (`file://` HTML), web apps, or noVNC desktop views; URL, open/closed state, zoom (Ctrl + mouse wheel, Ctrl+0 resets) and the last 5 visited pages persist per agent; Esc returns to the chat

**Workflows and tasks**
- Step workflows: Runner runs, app hard checks, Owner reviews and fixes, with max tries and skippable steps
- Workflow editor (table or JSON) and a recent-runs view with per-step results
- Task-based execution with Force updateTodos for checklist-style work

**3-level memory and context**
- **L1 Short-term working memory:** recent chat turns plus the agent's workspace `memory.md`
- **L2 Local per-agent LLM wiki:** private Obsidian-like wiki (`<workspace>/memory/`) via `memory_*` tools (`scope: "local"`)
- **L3 Shared app-wide LLM wiki:** cross-agent knowledge base (`index.md`, `notes/`, `log.md`) via `memory_*` tools (`scope: "shared"`)
- One customizable `SYSTEM.md` for every agent; `ARCHITECTURE.md` available in-app and to agents
- Shared skills folder (`SKILL.md` per skill, catalog injected every turn)

**Tools and integrations**
- **Unified Control Plane MCP (`tecadrise`)** on `127.0.0.1:8787` (`POST /mcp` and `POST /api/tools/:name`) with role-scoped Bearer tokens (`external`, `owner`, `runner`, `run`) — copyable `mcp.json` in **Settings → MCP**
- Common MCP servers for all agents plus per-agent MCP JSON
- HTTP connectors (GitHub, Zoho, AgentMail, Sandbox MCP, **Playwright Extension**, and more). Playwright Extension is a managed local HTTP MCP that drives your running Chrome/Brave via the Playwright MCP Bridge (token in `secrets.bin`); it does not launch a separate agent browser
- Copy and save images from chat; autolinked `http(s)` URLs including those with underscores
- Per-agent **Sandbox microVM** isolation (Cloud Hypervisor via [sandbox-mcp](https://github.com/tecadrise-ai/sandbox-mcp)): disables local Windows shell/file tools when enabled, optional **Mount local workspace** with **Read only** mode, scopes secrets to `/workspace/.sbx/keys.env`, and keeps connectors working
- Attachments: images to the model, other files to `uploads/`

**Scheduling and control**
- Routines: interval, loop, daily, weekly, once or cron, with pause, resume and run-now; a loop waits its delay after each run finishes, and the chat header shows the agent's next scheduled run
- Windows toast notifications when an agent or step needs your action
- Small unread number on the taskbar icon after an agent finishes a turn you have not opened (not while it is still working)

**Observability**
- Live turn status (phase label plus `MM:SS.t [MM:SS.t]` total and step timers) from SDK/MCP startup through thinking, tools, and writing
- Sidebar **!** when a newer installer is on tecadrise.ai (checked at startup); click opens **Settings → Updates**
- Each agent's chat transcript remembers its scroll position when you switch bots
- Chat bubble footer with Runner/Owner role, finish time and token usage
- Local usage table (tokens per agent)
- JSONL traces for chat turns and step workflows (30-day retention)

## Architecture

```mermaid
flowchart LR
    UI["React UI<br/>chat, embedded browser, workflow editor"] -- "preload (window.tecapi)" --> Main["Electron main process"]
    API["Control Plane MCP<br/>127.0.0.1:8787 (Bearer auth)"] --> Main
    Main --> Runner["Agent runner<br/>Runner & Owner roles"]
    Main --> Sched["Scheduler<br/>routines, cron"]
    Main --> WF["Workflow engine<br/>Runner, checks, Owner"]
    Runner --> SDK["Cursor SDK"]
    Runner --> BYOK["BYOK<br/>OpenAI-compatible APIs"]
    Runner --> MCP["Unified tecadrise MCP<br/>+ Sandbox & Connectors"]
    Main --> DB[("sql.js database<br/>chats, agents, runs")]
    Main --> Sec[("secrets.bin<br/>safeStorage")]
    Main --> Mem[("3-Level Memory<br/>L1 · L2 Local · L3 Shared")]
```

Every agent turn gets the same context: `SYSTEM.md`, `MEMORY.md`, identity/paths, skills index, its Soul, its scoped MCP tools and recent chat. The in-app version of this diagram is zoomable (Ctrl + wheel) and includes full Control Plane MCP and Sandbox MCP tool tables.

![Architecture diagram in Settings](docs/screenshots/architecture-diagram.png)

## How a step workflow runs

```mermaid
flowchart LR
    S["Step opens"] --> R["Runner_llm<br/>does the step"]
    R --> C{"Hard checks<br/>(app)"}
    C -- fail --> R
    C -- pass --> O{"Owner_llm<br/>review"}
    O -- reject or fix --> R
    O -- approve --> N["Next step"]
```

A step fails for good only after its max tries; skippable steps can be skipped. The Runner always does the work, and the Owner only reviews and fixes.

![Workflows map](docs/screenshots/workflows-diagram.png)

## Sandbox microVM isolation

Agents can run inside their own isolated Linux **Cloud Hypervisor microVM** via [sandbox-mcp](https://github.com/tecadrise-ai/sandbox-mcp) instead of running commands on your Windows PC.

```mermaid
flowchart LR
    A["Sandboxed agent"] -- "tecadrise-sandbox<br/>(pinned TLS + Bearer)" --> VM["Linux microVM<br/>/workspace · /workspace/.sbx/keys.env"]
    A -- "host MCP" --> Conn["Connected apps<br/>GitHub, Zoho, AgentMail, …"]
    A -. "blocked" .-> Win["Windows host<br/>shell & filesystem"]
```

- **Hard OS isolation:** When Sandbox mode is **ON** for an agent, local Windows shell and filesystem tools are disabled (Cursor SDK `disallowedTools` + `tecadrise-host` omits `shell`, `list_dir`, `read_file`, `write_file`). All command execution and file work goes through `tecadrise-sandbox` inside the microVM.
- **Per-agent resources, workspace mount & persistence:** Pick the guest image, vCPU, RAM, idle auto-stop, toggle **Internet access**, and optionally **Mount local workspace** (with a **Read only** toggle to prevent the VM from modifying host files) in **Agent settings → Sandbox**. Files in `/workspace` persist between runs; resetting the image gives a fresh root disk while keeping `/workspace`.
- **Scoped secrets:** `secrets.bin` is never exposed to the VM. Only the specific keys you pick under **Allowed keys** are written to `/workspace/.sbx/keys.env` (`source /workspace/.sbx/keys.env`). Agent tokens and the pinned self-signed TLS certificate stay in the Electron main process (`secrets.bin`).
- **Connectors still work:** Connected apps (GitHub, Zoho Mail, AgentMail, Canva, ElevenLabs, Fal.ai, etc.), routines, workflows, and inter-bot messaging stay available while the agent is sandboxed. A green **Sandbox** badge appears in the chat header whenever isolation is active.
- **Setup:** Configure the server address, SHA-256 TLS fingerprint, and admin key once in **Settings → Connectors → Sandbox MCP**, then register individual agents in **Agent settings → Sandbox**. Deleting an agent automatically unregisters its VM and token.

## Tech stack

| Layer | Technology |
|---|---|
| Desktop shell | Electron (context isolation, preload bridge) |
| UI | React 19, TypeScript, Vite |
| Agent runtime | Cursor TypeScript SDK, or BYOK OpenAI-compatible chat |
| Storage | sql.js (SQLite in WebAssembly), Electron `safeStorage` for secrets |
| Scheduling | cron-parser |
| Rendering | marked + DOMPurify |
| Packaging | electron-builder (NSIS installer) |
| Tests | Node built-in test runner (`node --test`) |

## Getting started

### Requirements

- Windows 10 or 11, 64-bit
- A Cursor API key ([dashboard](https://cursor.com/dashboard)) for Cursor SDK agents, **or** a BYOK provider key
- From source only: Node.js 22.13+ and npm 10+

### Install

1. [Download the Windows installer](https://tecadrise.ai/downloads/tecadrisebot/TecAdRiseBot-Setup-win64.exe) and run it.
2. Open **Settings → API Keys**, paste a Cursor API key and save. Or open **Settings → BYOK**, add a provider and key, and set the agent's Runtime to BYOK.
3. Pick a model, create an agent and send a message.

### Run from source

```powershell
git clone https://github.com/tecadrise-ai/TecAdRiseBot.git
cd TecAdRiseBot
npm install
npm run dev
```

## Configuration

On first launch the app copies these into App data if they are missing:

| Default | Copied to | When |
|---|---|---|
| `SYSTEM.md`, `MEMORY.md` | App data | if missing |
| `defaults/skills/memory-management/` and `defaults/skills/tecadrisebot/` | App data `skills/` | if that skill folder has no `SKILL.md` yet |
| `defaults/mcp-servers.json` | Common MCP setting | only when that setting is empty |

The Playwright Extension connector needs Node/`npx` on PATH and the Playwright MCP Bridge extension in Chrome or Brave. AgentMail may open a browser login on first use. The app checks [latest.json](https://tecadrise.ai/downloads/tecadrisebot/latest.json) at startup and in **Settings → Updates**; the published installer, `latest.json` and the git tag are the same commit.

## Local HTTP API

All built-in capabilities are served through one Streamable HTTP Control Plane MCP server at `http://127.0.0.1:8787` (override with `TECADRISE_API_PORT`):

- `POST /mcp` — Streamable HTTP MCP endpoint (`tools/list`, `tools/call`)
- `POST /api/tools/:name` — JSON tool shortcut with the same Bearer auth and tool handlers
- `GET /api/health` — unauthenticated health probe

Every tool call requires a role-scoped Bearer token (`external`, `owner`, `runner`, or `run`). Copy your `external` token or ready-made `mcp.json` from **Settings → MCP → External Control Plane MCP**. Full reference in [docs/control-plane.md](docs/control-plane.md).

```powershell
# list agents
curl -X POST http://127.0.0.1:8787/api/tools/agent_list `
  -H "Authorization: Bearer <YOUR_EXTERNAL_TOKEN>" `
  -H "Content-Type: application/json" `
  -d "{}"

# send a message to an agent (supports "name", "name:runner", "name:owner", or UUID)
curl -X POST http://127.0.0.1:8787/api/tools/agent_send `
  -H "Authorization: Bearer <YOUR_EXTERNAL_TOKEN>" `
  -H "Content-Type: application/json" `
  -d "{\"target\":\"MarketNews:owner\",\"text\":\"Status update\"}"
```

## Project structure

```text
TecAdRiseBot/
├── electron/              # main process
│   ├── main.ts            # app entry, windows, IPC
│   ├── agentRunner.ts     # runs agent turns (Cursor SDK or BYOK)
│   ├── byok/              # OpenAI-compatible providers
│   ├── workflows/         # step workflow engine and hard checks
│   ├── scheduler.ts       # routines and cron
│   ├── controlPlane.ts    # local HTTP API
│   ├── hostMcp.ts         # MCP servers
│   ├── connectors.ts      # HTTP connectors
│   ├── secrets.ts         # encrypted secrets.bin
│   ├── db.ts              # sql.js database
│   ├── notify.ts          # Windows toasts and taskbar unread overlay
│   └── preload.ts         # window.tecapi bridge
├── src/                   # React UI (components, hooks, lib, styles)
├── defaults/              # bundled skills and MCP config
├── CHANGELOG.md           # user-facing release notes
├── docs/                  # API docs and screenshots
├── scripts/               # icon helpers
├── tests/                 # pyramid: unit, integration, security, e2e, load, evals
├── tests/test_pyramid.md  # how the six layers are run
├── SYSTEM.md              # default system prompt for every agent
├── MEMORY.md              # default memory instructions
└── ARCHITECTURE.md        # architecture sent to agents every turn
```

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Electron + Vite with hot reload |
| `npm test` | Layers 1–3: unit, integration, security |
| `npm run test:e2e` | Layer 4: Playwright against the built Electron app |
| `npm run test:load` | Layer 5: local HTTP soak and parallel fake BYOK turns |
| `npm run evals:sample` | Layer 6: sample chat/workflow rows for labeling |
| `npm run evals:count` | Layer 6: count labeled failure tags |
| `npm run evals:run` | Layer 6: run binary eval checks on a labeled CSV |
| `npm run evals:agree` | Layer 6: agreement of checks vs human labels |
| `npm run build` | Type-check and production build |
| `npm run dist` | Windows NSIS installer and unpacked app in `release/dist` |

**Test pyramid** (most tests at the bottom; paid model runs last and few):

```
          6. LLM evals     sample, label, binary checks; live model last
         5. Load           HTTP soak + parallel fake BYOK
        4. E2E             real window, only flows that break in UI
       3. Security         canaries, tokens, path jail, local HTTP
      2. Integration       fake BYOK + fake SDK + workflow pump
     1. Unit               node:test, fake clocks, no Electron window
```

Run every layer from Windows: `tests\run_all_tests.bat` (unit, integration, security, e2e, load). Evals are not in that bat; they need labeled CSVs and stay off `npm test`. Details: [tests/test_pyramid.md](tests/test_pyramid.md).

Public downloads are on the [product page](https://tecadrise.ai/products/tecadrisebot). User-facing notes: [CHANGELOG.md](CHANGELOG.md). Contributors: bump `package.json` `version`, add a **CHANGELOG** section, sync this README (badge and features) and the GitHub About description/topics, tag `vX.Y.Z` on that commit, and `npm run dist` for a local installer. GitHub tags are the source of truth for source; the hosted Setup.exe is published from a private machine.

## Screenshots

| | |
|---|---|
| **Embedded Browser (live local dashboard)**<br>![Embedded Browser showing live local HTML dashboard](docs/screenshots/browser-dashboard.png) | **Embedded Browser (noVNC desktop VM)**<br>![Embedded Browser showing Windows VM via noVNC](docs/screenshots/browser-novnc-vm.png) |
| **Inter-bot communication**<br>![Inter-bot messaging in chat](docs/screenshots/chat-interbot.png) | **Scheduled routine & task list**<br>![Scheduled routine in chat](docs/screenshots/chat-scheduled-routine.png) |
| **Sandbox microVM settings**<br>![Agent Sandbox microVM settings](docs/screenshots/agent-settings-sandbox.png) | **Control Plane MCP tool matrix**<br>![Control Plane MCP scopes and tools](docs/screenshots/settings-control-plane-mcp.png) |
| **Workflow editor**<br>![Workflow table editor](docs/screenshots/workflow-table-editor.png) | **Recent runs**<br>![Workflow recent runs](docs/screenshots/workflow-recent-runs.png) |
| **Shared memory in chat**<br>![Chat with shared memory](docs/screenshots/chat-shared-memory.png) | **Usage & billing**<br>![Usage and billing](docs/screenshots/settings-usage.png) |
| **Per-agent settings**<br>![Agent general settings](docs/screenshots/agent-settings-general.png) | **Routines**<br>![Routine editor](docs/screenshots/agent-settings-routines.png) |

The usage table is counted locally from saved replies; your provider still bills the key, so it is not an invoice.

## Security

- Electron `contextIsolation: true`, `nodeIntegration: false`, preload bridge only (`window.tecapi`)
- API keys, sandbox tokens, and the external Control Plane MCP Bearer token are stored with Electron `safeStorage` in `secrets.bin`, never in the database
- Optional per-agent Cloud Hypervisor microVM isolation via [sandbox-mcp](https://github.com/tecadrise-ai/sandbox-mcp): pinned TLS fingerprint, Windows shell/file tools disabled while active, optional read-only workspace mount, and scoped secrets via `/workspace/.sbx/keys.env`
- The Control Plane MCP binds `127.0.0.1` only and enforces role-scoped Bearer tokens (`external`, `owner`, `runner`, `run`) plus Host/Origin checks — runners cannot modify their own Soul, Routines, or Workflows or self-approve steps

## License

[MIT](LICENSE) © TecAdRise · [tecadrise.ai](https://tecadrise.ai)
