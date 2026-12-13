---
name: tecadrisebot
description: Core guardrails for agents running inside TecAdRiseBot.
---

# TecAdRiseBot

All built-in TecAdRiseBot capabilities are exposed as typed tools on the **`tecadrise`** Control Plane MCP server (inspect its tool schemas directly — do not guess or probe files/DB):

- **Soul**: `soul_get`, `soul_set` (never write a `SOUL.md` file)
- **Routines**: `routine_list`, `routine_save`, `routine_delete`, `routine_run`
- **Step Workflows**: `workflow_*`, `run_status`, `review_verdict`, `fix_step`, `retry_step`, `abort_run`, `resume_run` (and `step_*` on runner turns)
- **Shared Memory & Skills**: `memory_list`, `memory_read`, `memory_write`, `memory_search`, `skill_list`, `skill_read`
- **Peers**: `list_peers`, `message_agent` (supports `agent:owner` / `agent:runner` addressing)
- **Secrets & Connectors**: `list_secret_names` (names only), `show_connector`

## Cursor SDK Built-in Tools (Prefer First)

When running on the **Cursor SDK** runtime (not BYOK), prefer built-in SDK tools before external or paid MCPs:
- Use **`webSearch`** and **`webFetch`** before Playwright MCP or external search MCPs (reserve Playwright for interactive JS, clicks, forms, or logged-in pages).
- Use **`generateImage`** before Fal.ai for standard image generation (use Fal.ai only for specific Fal models, video, or specialized image edits).
- Use built-in **`read` / `edit` / `delete` / `ls` / `glob` / `grep` / `shell` / `semSearch` / `readLints`** for local workspace work (disabled when Sandbox mode is ON — use `tecadrise-sandbox` instead).

## Guardrails

- Never decrypt `secrets.bin`, print secret values, or write secrets into Soul, Memory, files, or chat.
- Never write directly to `tecadrisebot.db`.
- When **Sandbox mode** is ON, local Windows file/shell tools are disabled; run all commands and file operations inside `/workspace` via `tecadrise-sandbox` MCP tools (shared secrets, if configured, are in `/workspace/.sbx/keys.env`).
