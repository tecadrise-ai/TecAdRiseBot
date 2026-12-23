# Changelog

User-facing changes for TecAdRiseBot, newest first. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version numbers follow `package.json` / git tags `vX.Y.Z`.

Internal deploy steps stay on this machine in the gitignored `release/` folder. They are not part of this file.

## [Unreleased]

## [0.1.17] — 2026-12-23

### Added

- Small unread number on the Windows taskbar icon (same idea as Cursor), shown only after an agent **finishes** a turn (not while it is still working), and cleared when you open that agent
- The chat header shows when the agent's next scheduled run is due (**Next:** date and time)
- Press **Esc** in the embedded browser to go back to the chat
- **Ctrl + mouse wheel** zooms the embedded browser (**Ctrl+0** resets to 100%); each agent keeps its own zoom
- The embedded browser remembers each agent's last 5 pages; click the address bar to see and reopen them

### Changed

- The "working" dots in chat are the same green as the running light in the sidebar

### Fixed

- Screenshots and other files saved by the Playwright browser tool now go to the agent's workspace, not the app's own folder
- **Loop** routines now wait their delay after a run **finishes** (including every step of a step workflow), not from when it started

## [0.1.16] — 2026-12-17

### Added

- Startup check against tecadrise.ai for a newer installer; a **!** next to Connectors in the sidebar opens **Settings → Updates** when a download is available

### Fixed

- Runner Control Plane tokens can no longer start owner-scoped turns
- Generated-image and chat-image handling no longer read arbitrary local files or UNC/protocol-relative URLs
- Canva, ElevenLabs, and Zoho OAuth, BYOK MCP/chat, GitHub, and Fal no longer follow unpinned redirects with secrets
- Workflow file/command checks stay in the runner workspace; chat-image proxy blocks private/loopback hosts
- Web pages in the agent Browser cannot navigate to `file:` URLs; GitHub `get_file` stays under `/contents/`; workflow traces redact owner/error/blocked reasons
- `app:openPath` and workspace paths stay under app data

## [0.1.15] — 2026-12-16

### Fixed

- External Control Plane MCP Bearer token is actually stored in `secrets.bin` (Rotate, Reveal, and Cursor/Claude MCP auth all work)
- Long agent turns no longer wipe thinking, answer, timestamp, and tool usage, leaving only the live timer until the turn finished
- Only one live-status timer is shown per streaming turn (no stacked `Waiting for model response…` bubbles)

## [0.1.14] — 2026-12-14

### Added

- **Playwright Extension connector** (Settings → Connectors): managed local HTTP MCP (`--extension`) with the extension token stored in `secrets.bin`, optional Brave/Chrome path and session name; attaches to your running browser instead of launching a separate Playwright window
- Live turn status bar with a fixed-width timer (`MM:SS.t [step]`) and phase labels (`Starting Cursor SDK`, `Waiting for model response…`, `Thinking…`, `Running tool: …`, `Writing response…`) that keep ticking until the turn ends
- Copy and Save actions on images in chat
- Autolinked `http(s)` URLs in markdown, including paths with underscores
- Cursor SDK built-in tools table in **Settings → Architecture**, with a prefer-first prompt (use `webSearch`/`webFetch` before Playwright, `generateImage` before Fal.ai)
- Per-agent chat transcript scroll position when switching bots in the sidebar

### Changed

- Default Common MCP no longer ships a stdio `npx @playwright/mcp` server; leftover stdio Playwright entries are absorbed into the Playwright Extension connector
- Cursor SDK uses HTTP/1.1 streams and agent retries to reduce `NGHTTP2_INTERNAL_ERROR` / HTTP/2 reset failures

### Fixed

- Embedded Browser wheel events no longer scroll the chat, and returning from Browser keeps the transcript at the bottom when you were following new messages
- Duplicate live-status timer bubble no longer appears under a starting workflow card
- Sidebar last-message and chat URL handling for SDK-style links with underscores

## [0.1.13] — 2026-12-12

### Added

- **Unified Control Plane MCP (`POST /mcp` and `POST /api/tools/:name`)** with role-scoped Bearer tokens (`external`, `owner`, `runner`, `run`), replacing legacy unauthenticated `/api/*` and split `/mcp/{host,owner,run}` routes
- **External Control Plane MCP** card in **Settings → MCP** with live endpoint URL, rotatable Bearer token (`secrets.bin`), and copyable `mcp.json` snippet for Cursor / Claude / external scripts
- **`agent:role` addressing** (`"name"`, `"name:runner"`, `"name:owner"`, or UUID) for inter-bot messaging and external MCP `agent_send`
- **3-level memory architecture**: L1 short-term working memory (recent chat + `memory.md`), L2 per-agent local LLM wiki (`<workspace>/memory/` via `memory_*` with `scope: "local"`), and L3 app-wide shared LLM wiki (`scope: "shared"`)
- **Embedded per-agent Browser (`WebContentsView`)** toggled from the chat header globe icon: supports `http://`, `https://`, and local `file://` dashboards/HTML files, persists each agent's URL and open/closed view state across agent switches and restarts
- **Read-only local workspace mount** toggle under **Agent settings → Sandbox → Mount local workspace** (requires `sandbox-mcp` v0.1.2+)
- Control Plane MCP and Sandbox MCP tool/scope reference tables in **Settings → Architecture**

### Changed

- Inter-bot communication arrows now point left (`←`) for outgoing messages and right (`→`) for incoming replies, with an automatic startup migration for existing chat history
- Per-agent **Runner / Owner** chat toggle is now sticky across agent switches and restarts
- BYOK agents in Runner mode now display `Runner · BYOK · <model>` in the chat header subtitle

### Fixed

- Sidebar last-message previews now show the agent's visible answer instead of raw `<!--tec-think-->` tags (including an automatic startup migration for existing agent snippets)

## [0.1.12] — 2026-12-11

### Added

- Subtle unread message indicator in the sidebar (blue dot on the agent avatar, bold name, and dot on collapsed sections with unread chats), persisted across restarts
- Live Sandbox MCP health checks at startup, every 15 seconds, and on Connectors refresh: the chat header `Sandbox` badge turns red when `sandbox-mcp` is unreachable, and Settings → Connectors reports `Unreachable` instead of `Connected`
- Optional **Mount local workspace** toggle in Agent settings → Sandbox for local `sandbox-mcp` servers (mounts the agent's Windows workspace folder at `/workspace` inside the microVM when allowed by `sandbox-mcp.toml`)

## [0.1.11] — 2026-12-09

### Added

- Sandbox MCP connector (Settings → Connectors → Sandbox MCP) with pinned TLS fingerprint verification and admin key in `secrets.bin`
- Per-agent Sandbox tab (Agent settings → Sandbox) to register and configure isolated Cloud Hypervisor Linux microVMs (image, vCPU, RAM, idle stop, internet access, scoped allowed keys written to `/workspace/.sbx/keys.env`, reset image, unregister)
- Forced sandbox isolation when Sandbox is ON: local Windows shell and file tools are disabled while `tecadrise-sandbox` microVM tools, connected apps (GitHub, Zoho, etc.), and host tools stay available
- Green Sandbox indicator badge in the chat header when an agent runs in Sandbox mode
- Automatic sandbox unregister when deleting an agent; updated `tecadrisebot` skill with Sandbox guidance

### Fixed

- Packaged Windows installers now reliably seed bundled default skills (`tecadrisebot`, `memory-management`) into App data on both fresh installs and upgrades

## [0.1.10] — 2026-12-08

### Added

- Host `routine_list` / `routine_save` / `routine_delete` so agents can schedule workflows (`interval:1h`, cron, or loop)
- Host prompt names exact workflow_save check types and routine_save payload
- Run button next to Edit in Workflows; Traces button next to the run status badge

### Changed

- Agent traces are flat `YYYY-MM-DD_<id>.jsonl` files in `workspaces/<agent>/trace/` (no nested date folders)

## [0.1.9] — 2026-12-07

### Added

- Host prompt now names TecAdRiseBot step workflows, host tools, and fail-fast rules when built-in MCP is down

### Fixed

- Control plane binds the stored API port and steps to the next free port if the preferred one is in use, so host workflow MCP stays reachable
- Agent context menu and Move-to submenu stay on screen at the bottom of the sidebar
- Thinner scrollbar on the agent list

## [0.1.8] — 2026-12-04

### Added

- JSONL traces for chat turns and step workflows (redacted, 30-day retention)
- Contributor test pyramid: unit, integration, security, Electron E2E, load, and eval sampling/checks

### Changed

- Workflow skip only when the step is skippable
- README no longer carries an unofficial Grok/xAI disclaimer

### Security

- `secrets.bin` is not written in plaintext if OS encryption is unavailable

## [0.1.7] — 2026-12-03

### Added

- BYOK MCP search then execute (no full tool-schema dump to the model)
- Live used-tool labels in chat
- Host `list_dir` / `read_file` / `write_file` / `shell` for BYOK
- Custom BYOK provider preset

### Changed

- Thinking is kept across BYOK tool rounds
- OpenRouter 429 waits and retries
- No 24-round cap on the BYOK tool loop

Keys stay in `secrets.bin`.

## [0.1.6] — 2026

### Added

- Fal HTTP connector
- Drafts, auto-continue, Owner toggle, menus

## [0.1.5] — 2026

### Fixed

- BYOK preset TypeScript so the Windows installer builds

## [0.1.4] — 2026

### Changed

- Settings → Updates shows **TecAdRiseBot** and the app version

## [0.1.3] — 2026

### Added

- Settings → Updates checks tecadrise.ai for a newer installer
- Publish only when the git tag matches the exe

[Unreleased]: https://github.com/tecadrise-ai/TecAdRiseBot/compare/v0.1.17...HEAD
[0.1.17]: https://github.com/tecadrise-ai/TecAdRiseBot/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.16
[0.1.15]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.15
[0.1.14]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.14
[0.1.13]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.13
[0.1.12]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.12
[0.1.11]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.11
[0.1.10]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.10
[0.1.9]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.9
[0.1.8]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.8
[0.1.7]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.7
[0.1.6]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.6
[0.1.5]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.5
[0.1.4]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.4
[0.1.3]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.3
