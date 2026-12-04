import http from 'node:http';

export type FakeLlmErrorStep = {
  status: 429 | 500;
  headers?: Record<string, string>;
  body?: string;
};

export type FakeLlmReply = Record<string, unknown>;
export type FakeLlmStep = FakeLlmReply | FakeLlmErrorStep;

export type FakeLlmRequest = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  raw: string;
};

function isErrorStep(step: FakeLlmStep): step is FakeLlmErrorStep {
  return typeof (step as FakeLlmErrorStep).status === 'number';
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startFakeLlm(script: FakeLlmStep[]): Promise<{
  baseUrl: string;
  requests: FakeLlmRequest[];
  close: () => Promise<void>;
}> {
  const requests: FakeLlmRequest[] = [];
  let i = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !String(req.url || '').includes('/chat/completions')) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const raw = await readBody(req);
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      body = {};
    }
    requests.push({ method: req.method || 'POST', url: String(req.url || ''), headers: req.headers, body, raw });
    const step = script[i++];
    if (!step) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'fake llm script exhausted' } }));
      return;
    }
    if (isErrorStep(step)) {
      res.statusCode = step.status;
      for (const [k, v] of Object.entries(step.headers || {})) res.setHeader(k, v);
      res.setHeader('Content-Type', 'application/json');
      res.end(step.body ?? JSON.stringify({ error: { message: `fake ${step.status}` } }));
      return;
    }
    const payload = JSON.stringify(step);
    if (body.stream === true) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${payload}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(payload);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export function textReply(content: string, usage?: { prompt_tokens: number; completion_tokens: number }): FakeLlmReply {
  return {
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: usage?.prompt_tokens ?? 11,
      completion_tokens: usage?.completion_tokens ?? 7,
    },
  };
}

export function toolCallReply(
  name: string,
  args: Record<string, unknown>,
  usage?: { prompt_tokens: number; completion_tokens: number }
): FakeLlmReply {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_echo_1',
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: {
      prompt_tokens: usage?.prompt_tokens ?? 5,
      completion_tokens: usage?.completion_tokens ?? 3,
    },
  };
}
