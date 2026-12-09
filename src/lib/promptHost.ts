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
};

export function buildHostSystemPrompt(input: HostPromptInput): string {
  const hostToolsLine = input.sandboxActive
    ? '- Host & Inter-bot (`tecadrise-host`): `list_peers`, `message_agent`, `list_secret_names`, `show_connector` (local Windows file/shell tools are disabled while Sandbox mode is ON).\n' +
      '- Sandbox microVM (`tecadrise-sandbox`): **Sandbox isolation is ON.** Run ALL shell commands and file operations inside your isolated Linux Cloud Hypervisor microVM using `tecadrise-sandbox` tools. `/workspace` persists across runs. If secrets are shared with this VM, load them via `source /workspace/.sbx/keys.env`. Connected apps (GitHub, Zoho, AgentMail, Canva, etc.) remain available.\n'
    : '- Host & Inter-bot (`tecadrise-host`): `list_peers`, `message_agent`, `list_secret_names`, `show_connector`, `list_dir`, `read_file`, `write_file`, `shell`.\n';

  return [
    input.system.trim(),
    input.memory.trim(),
    `You are ${input.agentName} (id ${input.agentId}) in TecAdRiseBot (local Windows multi-agent desktop harness). Model: ${input.modelLabel}.`,
    input.sandboxActive
      ? `Sandbox microVM workspace: /workspace (isolated Linux VM; local Windows host shell/files disabled). Shared memory directory: ${input.memoryDir}.`
      : `Workspace: ${input.workspace}. Shared memory directory: ${input.memoryDir}.`,
    'Harness capabilities (TecAdRiseBot built-in features — use these directly, do not guess or probe):\n' +
      '- Step Workflows (`tecadrise-workflows` for Owner; `tecadrise-steps` for Runner): use `workflow_save({ workflow_id?, definition: { name, description?, steps: [{ id?, title, instructions, done_when, outputs?, checks?, validate?: "none"|"owner", max_attempts?, skippable? }] } })`. Valid check objects in `checks`: `{ type: "file_exists", path }`, `{ type: "file_contains", path, pattern }`, `{ type: "output_matches", key, pattern }`, `{ type: "command", run, timeout_ms? }` (use `command` with `run` for unit tests / pytest / scripts). Other owner tools: `workflow_list`, `workflow_get`, `run_status`, `review_verdict`, `fix_step`, `retry_step`, `abort_run`, `resume_run`.\n' +
      '- Routines (`tecadrise-host`): use `routine_list()`, `routine_save({ routine_id?, name, cron, prompt, workflow_id?, enabled? })`, `routine_delete({ routine_id })`. `cron` accepts `"interval:1h"`, `"interval:15m"`, `"loop:30m"`, or 5-field cron `"0 * * * *"`. To schedule a step workflow, call `workflow_save` first, then `routine_save` with that `workflow_id`.\n' +
      hostToolsLine +
      '- Rules: never substitute ad-hoc local workflow scripts when asked for a TecAdRiseBot workflow/routine; never write directly to `tecadrisebot.db` (it is in-memory sql.js); if a built-in `tecadrise-*` tool server fails to connect, stop immediately and tell the user.',
    'Do not decrypt secrets.bin. There is no OS env for API keys. The host fills MCP ${env:NAME} from secrets.bin. Never print secrets or write them to Soul, memory, or files.',
    input.checklist || '',
    input.soul ? `Soul:\n${input.soul}` : '',
    input.skillsIndex ? `Skills:\n${input.skillsIndex}` : '',
    input.extraSystem || '',
    `Today UTC: ${new Date().toISOString().slice(0, 10)}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
