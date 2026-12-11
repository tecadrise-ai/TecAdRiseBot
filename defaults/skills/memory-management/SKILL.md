---
name: memory-management
description: 3-level memory hierarchy (working memory.md, local agent LLM wiki, and app-level shared LLM wiki).
---

# Memory management (TecAdRiseBot)

TecAdRiseBot uses a **3-level memory model**:

1. **Short-term / working memory**: recent *N* chat messages + per-agent `memory.md` in the agent's workspace (or mounted `/workspace/memory.md` when Sandbox VM is ON). Keep it concise for active task notes and recent run lessons.
2. **Long-term local memory (`scope: "local"`)**: private per-agent LLM wiki under `<workspace>/memory/`, accessed via `memory_list`, `memory_read`, `memory_write`, `memory_search` with `scope: "local"`. Use for durable knowledge specific to this agent (its procedures, clients, domain notes).
3. **Long-term app-level shared memory (`scope: "shared"`, default)**: app-wide LLM wiki in the shared Memory directory, accessed via `memory_list`, `memory_read`, `memory_write`, `memory_search` with `scope: "shared"`. Use for durable facts every agent should know.

Always use the `memory_*` tools on the `tecadrise` MCP server for Levels 2 and 3 — they work identically both locally and inside a Sandbox microVM. Do not use the workspace `README` as memory.

## LLM Wiki Layout (both `local` and `shared` scopes)

```
index.md     # catalog: links to every note with a one-line blurb
log.md       # append-only timeline of what was learned/decided
raw/         # immutable source material (do NOT rewrite)
notes/       # agent-owned synthesis pages (one topic/entity per file)
```

## Operations

- **Query**: check workspace `memory.md` for short-term working notes. For long-term recall, read `index.md` via `memory_read` (`scope: "local"` and/or `"shared"`), open the linked notes, answer using them, and cite the note path.
- **Ingest / save (long-term)**: add or update a note in `notes/`, refresh `index.md`, and append a line to `log.md` as `## [YYYY-MM-DD] <topic> - <one line>` using `memory_write` with `scope: "local"` (agent-only) or `scope: "shared"` (app-wide).
- **Ingest / save (short-term)**: update workspace `memory.md` for active working notes; promote durable lessons into `memory/` (`notes/`) when they become permanent.
- **Link**: connect related notes with `[[wikilinks]]`. Keep notes short and one-topic.
- **Lint (occasionally)**: flag contradictions, stale claims vs newer sources, orphan notes, and missing index entries.

## Rules

- Never store secrets, API keys, tokens, or credentials in any memory level.
- Prefer updating an existing note over creating near-duplicates.
- `raw/` is read-only source; synthesis goes in `notes/`.
