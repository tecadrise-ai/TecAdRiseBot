import type {
  AgentOptions,
  AgentUsage,
  InteractionUpdate,
  ModelListItem,
  Run,
  RunResult,
  SDKAgent,
  SDKUserMessage,
  SendOptions,
  TokenUsage,
  ToolCallCompletedUpdate,
  ToolCallStartedUpdate,
} from '@cursor/sdk';

export type FakeSdkSend = {
  prompt: string | SDKUserMessage;
  opts: SendOptions | undefined;
  create: AgentOptions | undefined;
};

export type FakeSdkStep = {
  deltas?: InteractionUpdate[];
  result?: Partial<RunResult>;
  hang?: boolean;
  throw?: Error;
  onWait?: () => void;
};

const emptyUsage: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
};

export function textDelta(text: string): InteractionUpdate {
  return { type: 'text-delta', text } satisfies Extract<InteractionUpdate, { type: 'text-delta' }>;
}

export function thinkingDelta(text: string): InteractionUpdate {
  return { type: 'thinking-delta', text } satisfies Extract<InteractionUpdate, { type: 'thinking-delta' }>;
}

export function toolStarted(callId: string, command = 'echo hi'): ToolCallStartedUpdate {
  return {
    type: 'tool-call-started',
    callId,
    toolCall: { type: 'shell', args: { command } },
  } as ToolCallStartedUpdate;
}

export function toolCompleted(
  callId: string,
  status: 'success' | 'error' | 'omit',
  command = 'echo hi'
): ToolCallCompletedUpdate {
  const base = { type: 'shell' as const, args: { command } };
  if (status === 'omit') {
    return { type: 'tool-call-completed', callId, toolCall: base } as ToolCallCompletedUpdate;
  }
  if (status === 'error') {
    return {
      type: 'tool-call-completed',
      callId,
      toolCall: { ...base, result: { status: 'error', error: 'boom' } },
    } as ToolCallCompletedUpdate;
  }
  return {
    type: 'tool-call-completed',
    callId,
    toolCall: {
      ...base,
      result: {
        status: 'success',
        value: { exitCode: 0, signal: '', stdout: 'hi', stderr: '', executionTime: 1 },
      },
    },
  } as ToolCallCompletedUpdate;
}

export function okResult(text: string, usage?: Partial<TokenUsage>): RunResult {
  const u: TokenUsage = { ...emptyUsage, ...usage, totalTokens: (usage?.inputTokens || 0) + (usage?.outputTokens || 0) };
  return {
    id: 'run-ok',
    status: 'finished',
    result: text,
    usage: u,
  } satisfies RunResult;
}

export function errorResult(message: string, usage?: Partial<TokenUsage>): RunResult {
  return {
    id: 'run-err',
    status: 'error',
    error: { message },
    ...(usage
      ? {
          usage: {
            ...emptyUsage,
            ...usage,
            totalTokens: (usage.inputTokens || 0) + (usage.outputTokens || 0),
          },
        }
      : {}),
  } satisfies RunResult;
}

export function createFakeCursorSdk(script: FakeSdkStep[] = []) {
  const sends: FakeSdkSend[] = [];
  const creates: AgentOptions[] = [];
  let createCount = 0;
  let sendCount = 0;
  let stepIndex = 0;
  let lastCreate: AgentOptions | undefined;

  const models = [
    { id: 'composer-2.5', displayName: 'Composer 2.5' },
  ] as ModelListItem[];

  function nextStep(): FakeSdkStep {
    const step = script[Math.min(stepIndex, script.length - 1)] ?? { result: okResult('ok') };
    stepIndex += 1;
    return step;
  }

  function makeRun(step: FakeSdkStep, agentId: string): Run {
    let cancelled = false;
    let settleWait: ((r: RunResult) => void) | null = null;
    const wait = (): Promise<RunResult> =>
      new Promise((resolve, reject) => {
        step.onWait?.();
        if (step.throw) {
          reject(step.throw);
          return;
        }
        if (step.hang) {
          settleWait = resolve;
          return;
        }
        resolve((step.result as RunResult) ?? okResult('ok'));
      });

    const run: Run = {
      id: `run-${sendCount}`,
      agentId,
      status: 'running',
      supports: () => true,
      unsupportedReason: () => undefined,
      stream: async function* () {
        /* host reads tools from onDelta */
      },
      conversation: async () => [],
      wait,
      cancel: async () => {
        cancelled = true;
        settleWait?.({ id: 'run-cancel', status: 'cancelled' } satisfies RunResult);
      },
      onDidChangeStatus: () => () => undefined,
    };
    void cancelled;
    return run;
  }

  function makeHandle(): SDKAgent {
    const agentId = `fake-${createCount}`;
    const handle: SDKAgent = {
      agentId,
      model: undefined,
      send: async (message: string | SDKUserMessage, options?: SendOptions) => {
        sendCount += 1;
        sends.push({ prompt: message, opts: options, create: lastCreate });
        const step = nextStep();
        for (const d of step.deltas ?? []) {
          await options?.onDelta?.({ update: d });
        }
        return makeRun(step, agentId);
      },
      close: () => undefined,
      reload: async () => undefined,
      [Symbol.asyncDispose]: async () => undefined,
      listArtifacts: async () => [],
      downloadArtifact: async () => Buffer.alloc(0),
      getUsage: async (): Promise<AgentUsage> => ({ usage: emptyUsage, runs: [] }),
    };
    return handle;
  }

  const Agent = {
    create: async (opts: AgentOptions): Promise<SDKAgent> => {
      createCount += 1;
      lastCreate = opts;
      creates.push(opts);
      return makeHandle();
    },
    delete: async () => undefined,
  };

  const Cursor = {
    models: {
      list: async () => models,
    },
  };

  const sdk = { Agent, Cursor } satisfies Pick<typeof import('@cursor/sdk'), 'Agent' | 'Cursor'>;

  return {
    sdk: sdk as unknown as typeof import('@cursor/sdk'),
    sends,
    creates,
    get createCount() {
      return createCount;
    },
    get sendCount() {
      return sendCount;
    },
    reset(next: FakeSdkStep[] = []) {
      script.length = 0;
      script.push(...next);
      sends.length = 0;
      creates.length = 0;
      createCount = 0;
      sendCount = 0;
      stepIndex = 0;
      lastCreate = undefined;
    },
  };
}
