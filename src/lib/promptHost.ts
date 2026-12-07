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
};

export function buildHostSystemPrompt(input: HostPromptInput): string {
  return [
    input.system.trim(),
    input.memory.trim(),
    `You are ${input.agentName} (id ${input.agentId}) in TecAdRiseBot (local Windows multi-agent desktop harness). Model: ${input.modelLabel}.`,
    `Workspace: ${input.workspace}. Shared memory directory: ${input.memoryDir}.`,
    'Harness capabilities: TecAdRiseBot has built-in Step Workflows (Runner executes steps via `tecadrise-steps`; Owner creates, edits, reviews, and fixes workflows via `tecadrise-workflows`: `workflow_list`, `workflow_get`, `workflow_save`, `run_status`, `review_verdict`, `fix_step`, `retry_step`, `abort_run`), Routines, Skills, and Host tools (`tecadrise-host`: `list_peers`, `message_agent`, `list_secret_names`, `show_connector`). When asked to create or edit a workflow in this app, use `workflow_save` on `tecadrise-workflows` so it is registered in the Workflows UI — never substitute ad-hoc local Python scripts and never write directly to `tecadrisebot.db` (it is in-memory sql.js). If a built-in `tecadrise-*` tool server fails to connect, stop immediately and tell the user instead of probing localhost or working around it.',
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
