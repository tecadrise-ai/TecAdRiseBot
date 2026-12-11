# TecAdRiseBot architecture

Local Windows Electron app. Named agents have chat, Soul, routines, workflows, and a workspace. Turns run on this PC through the Cursor SDK, or BYOK (OpenAI-compatible provider). One agent, one in-flight turn. Each Cursor SDK chat or routine turn is a **new** SDK agent; the previous one is deleted. The UI keeps chat history. We do not reuse SDK sessions.

**Host contract:** connected apps and catalog tools are available to every agent. Tool schemas are the capability list. Secrets stay in `secrets.bin`. The model never decrypts that file.

```
You / Routine / Interbot / External Control Plane MCP
        |
        v
   HOST (Electron)
        |  1. Bind `tecadrise` Control Plane MCP (Bearer-scoped) + connected apps + catalog + agent JSON (+ optional Sandbox VM).
        |  2. Fill MCP ${env:NAME} from secrets.bin
        |  3. SYSTEM.md + MEMORY.md + holdings paths + Soul
        v
   Cursor SDK or BYOK  -->  model
        v
   Workspace (or Sandbox VM), memory wiki, skills, connectors
```

```
User -> UI -> Main process -> Cursor SDK or BYOK -> model
              |- Scheduler: routines, workflow turns
              |- Unified Control Plane MCP (`POST /mcp`, `POST /api/tools/:name`) + connector proxies on 127.0.0.1:8787
              |- SQLite + App data: workspaces, memory, skills, secrets.bin
```

## This message

Every turn binds **every connected app**, the **MCP catalog**, this agent’s JSON, and the unified **`tecadrise`** Control Plane MCP server (authenticated with a capability-scoped Bearer token: `soul_*`, `routine_*`, `workflow_*`, `memory_*`, `skill_*`, `list_peers`, `message_agent` with `agent:owner` / `agent:runner` addressing, `list_secret_names`, `show_connector`, plus workspace file/shell tools when Sandbox is OFF). External agents connect to the same `POST /mcp` endpoint using an admin Bearer token from Settings → MCP. Disconnected apps get `show_connector` and the Connectors pane, not a dead schema dump. The model decides whether to call a tool.

SYSTEM.md and MEMORY.md are inlined every turn. This file stays a Settings document. The memory directory path is in the prompt; MEMORY.md says how to use it.

## Where things live

| What | Where | How it is used |
| --- | --- | --- |
| API keys, SSH keys, tokens | `secrets.bin` (Settings → API Keys / MCP) | Host fills MCP `${env:NAME}` and validates Control Plane Bearer tokens. `list_secret_names` returns names only; raw values are never exposed over MCP or HTTP. |
| Cursor SDK key | same file, host-only | Never in the model. |
| BYOK provider keys | same file, Settings → BYOK | Host-decrypt only. Never git, Soul, Memory, or OS env. Connectors are HTTP, never npx. |
| Connectors | Settings → Connectors | Bound every turn when the account is connected. Every agent can use them. HTTP MCP only. |
| Extra MCP | Settings → MCP catalog | Bound every turn for every agent. Agent JSON is extra for that agent. |
| Soul | agent `instructions` | In the host prompt. |
| Short-term memory | recent chat + workspace `memory.md` | Active working notes (local workspace or mounted `/workspace` in Sandbox VM). |
| Long-term local memory | `<workspace>/memory/` | Per-agent LLM wiki (`index.md`, `notes/`, `log.md`, `raw/`) via `memory_*` tools (`scope: "local"`). |
| Long-term shared memory | App Memory directory | App-wide shared LLM wiki via `memory_*` tools (`scope: "shared"`). `MEMORY.md` (inlined) explains all 3 levels. |
| Skills | Skills directory | Index in the prompt. The agent opens `SKILL.md` when that skill helps. Product skill: `tecadrisebot`. |

No OS env for secrets.bin names. Do not decrypt `secrets.bin`. Do not write keys to Soul, memory, disk, or `~/.ssh`.

## Step workflows

Runner sees only the open step. Owner reviews and fixes. The app runs hard checks. Human Retry / Skip / Abort. Host tool MCP for workflows attaches every turn. Kickoff, review, and fix prompts are the job, not a standing essay.

## Rules

- Write only in the agent workspace.
- Talk to another agent with `list_peers` then `message_agent`. That call waits and returns `{ reply }`. Target must be idle. Do not curl the control plane.
- Never print secret values.
