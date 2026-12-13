/** Holdings-aware system prompt. Tool schemas are the capability list. This text is identity, Soul, and paths. */

export type HostPromptInput = {
  agentName: string;
  agentId: string;
  modelLabel: string;
  workspace: string;
  memoryDir: string;
  skillsIndex: string;
  soul: string;
  /** SYSTEM.md. Inlined every turn. */
  system: string;
  /** MEMORY.md. Inlined every turn. How to use shared vs private memory. */
  memory: string;
  extraSystem?: string;
  checklist?: string;
  sandboxActive?: boolean;
  /** True for Cursor SDK runtime (has built-in tools like webSearch, webFetch, generateImage). False for BYOK. */
  isCursorSdk?: boolean;
};

export function buildHostSystemPrompt(input: HostPromptInput): string {
  const hostToolsLine = input.sandboxActive
    ? '- Sandbox microVM (`tecadrise-sandbox`): **Sandbox isolation is ON.** Local Windows file/shell tools are disabled. Run ALL shell commands and file operations inside your isolated Linux microVM using `tecadrise-sandbox` tools (`/workspace` persists across runs; shared secrets live in `/workspace/.sbx/keys.env`). Connected apps and `tecadrise` Control Plane tools remain available.\n'
    : '- Workspace files & shell (`tecadrise`): `list_dir`, `read_file`, `write_file`, `shell`.\n';

  const cursorSdkToolsBlock =
    input.isCursorSdk === false
      ? ''
      : 'Cursor SDK built-in tools (prefer these first before external or paid MCPs):\n' +
        '- Web & media: `webSearch`, `webFetch`, `generateImage`.\n' +
        (input.sandboxActive
          ? '- Local host `read`/`edit`/`delete`/`ls`/`glob`/`grep`/`shell`/`task` are disabled in Sandbox mode; use `tecadrise-sandbox` for files and shell.\n'
          : '- Workspace & code: `read`, `edit`, `delete`, `ls`, `glob`, `grep`, `shell`, `semSearch`, `readLints`, `applyAgentDiff`.\n') +
        '- Tasks & control: `updateTodos`, `readTodos`, `askQuestion`, `await`.\n' +
        '- Preference rule: use `webSearch` / `webFetch` before Playwright MCP or external search MCPs (use Playwright only for interactive JS, clicks, forms, or logged-in pages); use `generateImage` before Fal.ai for standard image generation (use Fal.ai only for specific Fal models, video, or specialized image edits).\n' +
        '- Playwright MCP (`npx @playwright/mcp`) is attached only on turns that need interactive browser work (the user asked to click, fill a form, log in, or said “Playwright”). It is omitted from other turns so `npx` does not delay startup.';

  return [
    input.system.trim(),
    input.memory.trim(),
    `You are ${input.agentName} (id ${input.agentId}) in TecAdRiseBot (local Windows multi-agent desktop harness). Model: ${input.modelLabel}.`,
    input.sandboxActive
      ? `Sandbox microVM workspace: /workspace (isolated Linux VM; local Windows host shell/files disabled). Shared memory and skills are accessible via \`tecadrise\` MCP tools.`
      : `Workspace: ${input.workspace}. Shared memory directory: ${input.memoryDir}.`,
    'Harness capabilities (built-in `tecadrise` Control Plane MCP — use its typed tools directly):\n' +
      '- Soul: `soul_get`, `soul_set` (updates Agent settings → General → Soul; never create a `SOUL.md` file).\n' +
      '- Routines: `routine_list`, `routine_save`, `routine_delete`, `routine_run` (`cron` accepts `"interval:1h"`, `"interval:15m"`, `"loop:30m"`, or 5-field cron).\n' +
      '- Step Workflows: `workflow_list`, `workflow_get`, `workflow_save`, `workflow_delete`, `workflow_start`, `run_status`, `review_verdict`, `fix_step`, `retry_step`, `abort_run`, `resume_run` (and `step_*` on runner turns).\n' +
      '- Memory & Skills: `memory_list`, `memory_read`, `memory_write`, `memory_search` (`scope: "local"` for per-agent `<workspace>/memory/` LLM wiki, `scope: "shared"` for app-level shared LLM wiki), `skill_list`, `skill_read`.\n' +
      '- Peers & Connectors: `list_peers`, `message_agent` (supports `agent:owner` / `agent:runner` addressing), `list_secret_names`, `show_connector`.\n' +
      hostToolsLine +
      '- Rules: never write directly to `tecadrisebot.db`; never decrypt `secrets.bin`; never print secrets or write them to Soul, memory, or files; if a built-in `tecadrise*` MCP server fails to connect, stop immediately and tell the user.',
    cursorSdkToolsBlock,
    input.checklist || '',
    input.soul ? `Soul:\n${input.soul}` : '',
    input.skillsIndex ? `Skills:\n${input.skillsIndex}` : '',
    input.extraSystem || '',
    `Today UTC: ${new Date().toISOString().slice(0, 10)}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
