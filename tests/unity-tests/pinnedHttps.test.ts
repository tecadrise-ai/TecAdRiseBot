import assert from 'node:assert/strict';
import test from 'node:test';
import { isPinnedHttpsUrl, pinHttpsUrl } from '../../src/lib/pinnedHttps.ts';

const hosts = ['mcp.canva.com', 'canva.com'];

test('pinHttpsUrl keeps expected https hosts and drops others', () => {
  assert.equal(isPinnedHttpsUrl('https://mcp.canva.com/authorize', hosts), true);
  assert.equal(
    pinHttpsUrl('https://mcp.canva.com/token', hosts, 'https://mcp.canva.com/token'),
    'https://mcp.canva.com/token'
  );
  assert.equal(
    pinHttpsUrl('https://evil.example/token', hosts, 'https://mcp.canva.com/token'),
    'https://mcp.canva.com/token'
  );
  assert.equal(pinHttpsUrl('http://mcp.canva.com/token', hosts, 'https://mcp.canva.com/token'), 'https://mcp.canva.com/token');
  assert.equal(isPinnedHttpsUrl('https://evil.example/x', hosts), false);
});
