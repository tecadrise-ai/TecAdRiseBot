import assert from 'node:assert/strict';
import test from 'node:test';
import { allowInPageNavigation, normalizeBrowserUrl } from '../../src/lib/agentBrowserUrl.ts';

test('http(s) pages cannot navigate to file: URLs', () => {
  assert.equal(allowInPageNavigation('https://example.com/', 'file:///C:/Windows/win.ini'), null);
  assert.equal(allowInPageNavigation('http://localhost:5173/', 'file:///C:/x'), null);
  assert.ok(allowInPageNavigation('https://example.com/', 'https://example.com/next'));
  assert.ok(allowInPageNavigation('file:///C:/docs/index.html', 'file:///C:/docs/other.html'));
});

test('normalizeBrowserUrl still accepts explicit local files and https', () => {
  assert.equal(normalizeBrowserUrl('https://tecadrise.ai'), 'https://tecadrise.ai/');
  assert.match(String(normalizeBrowserUrl('C:\\\\Temp\\\\x.html') || ''), /^file:/i);
});
