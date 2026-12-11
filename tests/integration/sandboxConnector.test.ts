import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { checkSandboxHealth, testSandboxConnection } from '../../electron/sandboxMcp.ts';

// A throwaway self-signed cert like the one sandbox-mcp makes (CA:true, SAN 127.0.0.1), created per run.
function openssl(): string {
  const git = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
  return process.platform === 'win32' && fs.existsSync(git) ? git : 'openssl';
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-tls-'));
const certFile = path.join(dir, 'cert.pem');
const keyFile = path.join(dir, 'key.pem');
let fp = '';
let httpsServer: https.Server;
let httpServer: http.Server;
let httpsUrl = '';
let httpUrl = '';
const seen: string[] = [];

function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  seen.push(String(req.headers.authorization || ''));
  res.writeHead(401, { 'content-type': 'application/json' });
  res.end('{"error":"unauthorized"}');
}

before(async () => {
  execFileSync(openssl(), [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', keyFile, '-out', certFile, '-days', '2', '-subj', '/CN=sandbox-mcp',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext', 'keyUsage=critical,digitalSignature,keyCertSign',
  ], { stdio: 'ignore' });
  const cert = fs.readFileSync(certFile, 'utf8');
  fp = 'sha256:' + new crypto.X509Certificate(cert).fingerprint256;
  httpsServer = https.createServer({ cert, key: fs.readFileSync(keyFile) }, answer);
  await new Promise<void>((r) => httpsServer.listen(0, '127.0.0.1', () => r()));
  httpsUrl = `https://127.0.0.1:${(httpsServer.address() as AddressInfo).port}/mcp`;
  httpServer = http.createServer(answer);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  httpUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
});

after(() => {
  httpsServer?.close();
  httpServer?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('testSandboxConnection', () => {
  it('passes over https when the fingerprint matches and returns the pinned cert', async () => {
    const r = await testSandboxConnection(httpsUrl, fp);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.status, 401);
    assert.match(String(r.certPem), /BEGIN CERTIFICATE/);
    assert.equal(new crypto.X509Certificate(String(r.certPem)).fingerprint256, fp.replace('sha256:', ''));
  });

  it('fails and sends nothing when the fingerprint does not match', async () => {
    const before = seen.length;
    const wrong = 'sha256:' + Array(32).fill('AA').join(':');
    const r = await testSandboxConnection(httpsUrl, wrong);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /does not match/i);
    assert.equal(seen.length, before);
  });

  it('requires a fingerprint for https', async () => {
    const r = await testSandboxConnection(httpsUrl, '');
    assert.equal(r.ok, false);
    assert.match(String(r.error), /fingerprint/i);
  });

  it('works over plain http on loopback without a fingerprint', async () => {
    const r = await testSandboxConnection(httpUrl, '');
    assert.equal(r.ok, true, r.error);
    assert.equal(r.status, 401);
    assert.equal(r.certPem, undefined);
  });

  it('refuses plain http to a remote host without connecting', async () => {
    const r = await testSandboxConnection('http://sandbox.example.com:8765/mcp', '');
    assert.equal(r.ok, false);
    assert.match(String(r.error), /https/i);
  });

  it('gives a clear error when nothing listens on the port', async () => {
    const r = await testSandboxConnection('https://127.0.0.1:1/mcp', fp);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /reach|refused/i);
  });

  it('never sends an Authorization header in the test', () => {
    assert.ok(seen.length >= 2);
    assert.ok(seen.every((h) => h === ''));
  });

  it('checkSandboxHealth returns ok for a live pinned server and fails when unreachable', async () => {
    const conn = await testSandboxConnection(httpsUrl, fp);
    assert.equal(conn.ok, true, conn.error);
    const up = await checkSandboxHealth({ url: httpsUrl, certPem: String(conn.certPem) });
    assert.equal(up.ok, true, up.error);

    const down = await checkSandboxHealth({ url: 'https://127.0.0.1:1/mcp', certPem: String(conn.certPem) });
    assert.equal(down.ok, false);
    assert.match(String(down.error), /reach|refused/i);

    const unpinned = await checkSandboxHealth({ url: httpsUrl, certPem: '' });
    assert.equal(unpinned.ok, false);
    assert.match(String(unpinned.error), /pinned/i);
  });
});
