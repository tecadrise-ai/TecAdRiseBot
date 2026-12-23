import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { stampWorkspace, workspaceMcpUrl } from '../../electron/playwrightWorkspaceProxy.ts';

describe('playwright workspace relay', () => {
  it('stamps tool calls only, and overrides a folder sent by the agent', () => {
    const call = { method: 'tools/call', params: { name: 'x', arguments: { filename: 'a.png', _meta: { cwd: 'C:/app' } } } };
    const out = JSON.parse(stampWorkspace(JSON.stringify(call), 'D:/agent'));
    assert.deepEqual(out.params.arguments, { filename: 'a.png', _meta: { cwd: 'D:/agent' } });
    const list = JSON.stringify({ method: 'tools/list', params: {} });
    assert.equal(stampWorkspace(list, 'D:/agent'), list);
    assert.equal(stampWorkspace('not json', 'D:/agent'), 'not json');
  });

  it('forwards to the server with the calling agent folder and rejects unknown keys', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tec-pwrelay-'));
    const upstream = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => res.end(JSON.stringify({ path: req.url, body: JSON.parse(body) })));
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    try {
      const url = await workspaceMcpUrl((upstream.address() as { port: number }).port, dir);
      const res = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ method: 'tools/call', params: { name: 'x', arguments: {} } }),
      });
      const seen = (await res.json()) as { path: string; body: { params: { arguments: { _meta: { cwd: string } } } } };
      assert.equal(seen.path, '/mcp');
      assert.equal(seen.body.params.arguments._meta.cwd, fs.realpathSync(dir));
      const bad = await fetch(url.replace(/[0-9a-f]{32}/, 'nope'), { method: 'POST', body: '{}' });
      assert.equal(bad.status, 404);
    } finally {
      upstream.closeAllConnections();
      upstream.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
