# System memory

Per-agent sticky rules stay in Soul. Memory has 3 levels:

1. **Short-term / working memory**: recent chat messages + per-agent `memory.md` in this agent's workspace (or mounted `/workspace/memory.md` in Sandbox VM).
2. **Long-term local memory**: this agent's private LLM wiki in `<workspace>/memory/` (`index.md`, `notes/`, `log.md`, `raw/`), accessed via `memory_*` tools with `scope: "local"`.
3. **Long-term app-level shared memory**: app-wide LLM wiki in the shared Memory directory, accessed via `memory_*` tools with `scope: "shared"` (default).

Never store secrets in any memory level.
Decide when a job needs memory; start from `index.md`, then open the linked note.
Do not glob the workspace just to look around.
