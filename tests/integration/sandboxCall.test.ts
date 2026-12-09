import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { callSandboxTool } from '../../electron/sandboxMcp.ts';

// Fake sandbox-mcp: JSON-RPC tools/call over HTTPS with a throwaway self-signed cert.
function openssl(): string {
  const git = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
  return process.platform === 'win32' && fs.existsSync(git) ? git : 'openssl';
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-call-'));
const certFile = path.join(dir, 'cert.pem');
const keyFile = path.join(dir, 'key.pem');
const otherCert = path.join(dir, 'other.pem');
const otherKey = path.join(dir, 'other-key.pem');
let cert = '';
let server: https.Server;
let url = '';
const seen: Array<{ auth: string; body: any }> = [];

function makeCert(c: string, k: string) {
  execFileSync(openssl(), [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', k, '-out', c, '-days', '2', '-subj', '/CN=sandbox-mcp',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext', 'keyUsage=critical,digitalSignature,keyCertSign',
  ], { stdio: 'ignore' });
}

function reply(res: http.ServerResponse, id: unknown, result: unknown, sse = false) {
  const payload = JSON.stringify({ jsonrpc: '2.0', id, result });
  if (sse) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`event: message\ndata: ${payload}\n\n`);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(payload);
}

function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw);
    const auth = String(req.headers.authorization || '');
    seen.push({ auth, body });
    if (auth !== 'Bearer good') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"unauthorized"}');
      return;
    }
    const tool = body.params?.name;
    if (tool === 'ok_tool') {
      reply(res, body.id, { content: [{ type: 'text', text: JSON.stringify({ ok: true, echo: body.params.arguments }) }], isError: false });
    } else if (tool === 'structured') {
      reply(res, body.id, { content: [{ type: 'text', text: 'ignored' }], structuredContent: { ok: true, s: 1 }, isError: false }, true);
    } else if (tool === 'bad_tool') {
      reply(res, body.id, { content: [{ type: 'text', text: 'already registered: use sandbox_new_token' }], isError: true });
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'Unknown tool' } }));
    }
  });
}

before(async () => {
  makeCert(certFile, keyFile);
  makeCert(otherCert, otherKey);
  cert = fs.readFileSync(certFile, 'utf8');
  server = https.createServer({ cert, key: fs.readFileSync(keyFile) }, handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});

after(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('callSandboxTool', () => {
  it('sends a tools/call with the Bearer token and returns the parsed result', async () => {
    const r = await callSandboxTool({ url, certPem: cert }, 'good', 'ok_tool', { a: 1 });
    assert.equal(r.ok, true, r.ok ? '' : r.error);
    if (r.ok) assert.deepEqual(r.data, { ok: true, echo: { a: 1 } });
    const last = seen[seen.length - 1];
    assert.equal(last.auth, 'Bearer good');
    assert.equal(last.body.method, 'tools/call');
    assert.equal(last.body.params.name, 'ok_tool');
  });

  it('reads structuredContent from an event-stream reply', async () => {
    const r = await callSandboxTool({ url, certPem: cert }, 'good', 'structured');
    assert.equal(r.ok, true);
    if (r.ok) assert.deepEqual(r.data, { ok: true, s: 1 });
  });

  it('turns a tool error into ok:false with the server text', async () => {
    const r = await callSandboxTool({ url, certPem: cert }, 'good', 'bad_tool');
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /already registered/);
  });

  it('turns a JSON-RPC error into ok:false', async () => {
    const r = await callSandboxTool({ url, certPem: cert }, 'good', 'nope');
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /Unknown tool/);
  });

  it('reports 401 for a wrong token', async () => {
    const r = await callSandboxTool({ url, certPem: cert }, 'wrong', 'ok_tool');
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.status, 401);
  });

  it('refuses a server whose certificate is not the pinned one and sends nothing', async () => {
    const before = seen.length;
    const r = await callSandboxTool({ url, certPem: fs.readFileSync(otherCert, 'utf8') }, 'good', 'ok_tool');
    assert.equal(r.ok, false);
    assert.equal(seen.length, before);
  });

  it('refuses https without a pinned certificate', async () => {
    const r = await callSandboxTool({ url, certPem: '' }, 'good', 'ok_tool');
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /Test connection/);
  });
});
