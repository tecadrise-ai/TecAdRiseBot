export type AgentRole = 'runner' | 'owner';

export type ParsedAgentTarget = {
  ref: string;
  role: AgentRole;
};

export type AgentLike = {
  id: string;
  name: string;
  config?: Record<string, unknown> | null;
};

export type ResolvedAgentTarget<T extends AgentLike = AgentLike> = {
  /** The addressed agent (e.g. videoBot). */
  agent: T;
  role: AgentRole;
  /** The agent whose turn actually runs (may be a separate configured workflowOwnerAgentId). */
  targetAgent: T;
  /** Set when role === 'owner'; identifies which runner's owner model/context applies. */
  ownerOfRunnerId?: string;
  /** Display label such as "videoBot:owner" or "videoBot". */
  label: string;
};

/**
 * Parses an agent target like "videoBot:owner", "videobot:runner", "videoBot", or "<uuid>:owner".
 * Role suffix is optional and case-insensitive (defaults to "runner").
 */
export function parseAgentTarget(raw: string): ParsedAgentTarget {
  const s = String(raw || '').trim();
  if (!s) throw new Error('Agent target is required (e.g. "videoBot", "videoBot:runner", or "videoBot:owner")');
  const m = /^(.*):(runner|owner)$/i.exec(s);
  if (m) {
    const ref = m[1].trim();
    if (!ref) throw new Error(`Invalid agent target "${raw}": missing agent name or id before :${m[2]}`);
    return { ref, role: m[2].toLowerCase() as AgentRole };
  }
  return { ref: s, role: 'runner' };
}

/**
 * Resolves a parsed or raw target against a list of agents.
 * Matches exact id first, then case-insensitive exact name.
 */
export function resolveAgentTargetFromList<T extends AgentLike>(
  raw: string,
  agents: readonly T[]
): ResolvedAgentTarget<T> {
  const { ref, role } = parseAgentTarget(raw);
  let agent = agents.find((a) => a.id === ref);
  if (!agent) {
    const lower = ref.toLowerCase();
    const matches = agents.filter((a) => a.name.trim().toLowerCase() === lower);
    if (matches.length > 1) {
      throw new Error(
        `Ambiguous agent name "${ref}" (${matches.length} agents match). Use the agent id instead.`
      );
    }
    agent = matches[0];
  }
  if (!agent) {
    throw new Error(`Agent "${ref}" not found`);
  }
  if (role === 'owner') {
    const configuredOwnerId =
      typeof agent.config?.workflowOwnerAgentId === 'string' ? agent.config.workflowOwnerAgentId.trim() : '';
    const ownerAgent = configuredOwnerId ? agents.find((a) => a.id === configuredOwnerId) : undefined;
    return {
      agent,
      role: 'owner',
      targetAgent: ownerAgent ?? agent,
      ownerOfRunnerId: agent.id,
      label: `${agent.name}:owner`,
    };
  }
  return {
    agent,
    role: 'runner',
    targetAgent: agent,
    label: agent.name,
  };
}
