# TecAdRiseBot Unified Control Plane MCP

One Streamable HTTP MCP endpoint (`POST /mcp`) and one generic HTTP tool bridge (`POST /api/tools/:name`) serve both internal agents and external agents (Cursor IDE, Claude Code, scripts), authenticated with capability-scoped Bearer tokens.

## Base URL

```
http://127.0.0.1:8787
```

- Binds **127.0.0.1 only** (never LAN/WAN).
- Protected by Host/Origin checks and **Bearer token authentication** on all endpoints except `GET /api/health`.
- Generate or rotate an external admin token in **Settings → MCP → Control Plane MCP**.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/mcp` | `Authorization: Bearer <token>` | Streamable HTTP MCP endpoint (`initialize`, `tools/list`, `tools/call`) |
| `POST` | `/api/tools/:name` | `Authorization: Bearer <token>` | Generic HTTP call to any tool permitted for the token's scope (JSON object body) |
| `GET` | `/api/health` | None | Liveness probe (`{ ok, app, port, mcpUrl }`) |

## Token Scopes

- **External (`tcr_<hex>`)**: external agents (Cursor IDE, Claude Code, scripts). Full app-wide access to `agent_*`, `soul_*`, `routine_*`, `workflow_*`, `memory_*` (`scope: "local" | "shared"`), `skill_*`, `list_peers`, `message_agent`, `list_secret_names`, `show_connector`, `settings_get`, `models_list`.
- **Owner (`tcr_owner_<agentId>.<hex>`)**: ephemeral, attached on Owner turns (`name:owner`, Owner UI toggle, workflow review/fix). Full control over that agent (`soul_set`, `routine_*`, `workflow_*`, `review_verdict`, `fix_step`, `retry_step`, `abort_run`, `resume_run`) plus all `runner` tools.
- **Runner (`tcr_runner_<agentId>.<hex>`)**: ephemeral, attached on normal Runner chats and routine turns. Work-only — can read Soul/Routines/Workflows, use Memory (`local`/`shared`), Skills, Peers, Connectors, Secret names, and local workspace tools (when Sandbox is OFF), but **cannot** modify its own Soul, Routines, or Workflows.
- **Workflow Runner (`tcr_run_<runId>.<token>`)**: ephemeral, attached during workflow runner step turns. Scoped strictly to `step_current`, `step_done`, `step_fail`, `step_skip`.

## Agent + Role Addressing (`agent:role`)

`agent_send` and `message_agent` accept:

- `"videoBot"` or `"videobot:runner"` — routes to the agent's Runner role (case-insensitive name or exact UUID).
- `"videoBot:owner"` — routes to the agent's Owner role (configured `workflowOwnerAgentId` if separate, or self-owned with the agent's Owner model settings).

## External Agent Setup (`mcp.json`)

```json
{
  "mcpServers": {
    "tecadrise": {
      "url": "http://127.0.0.1:8787/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

## Generic HTTP Tool Call Example

```bash
curl -s -X POST http://127.0.0.1:8787/api/tools/agent_send \
  -H "Authorization: Bearer $TECADRISE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"target":"videoBot:owner","text":"Review the latest workflow run."}'
```
