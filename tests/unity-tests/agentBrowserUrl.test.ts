import assert from 'node:assert/strict';
import test from 'node:test';
import { allowInPageNavigation, normalizeBrowserUrl, rememberBrowserUrl } from '../../src/lib/agentBrowserUrl.ts';

test('recent pages: newest first, unique, max 5, anchors count as the same page', () => {
  let h: string[] = [];
  for (const u of ['https://a/', 'https://b/', 'https://c/', 'https://a/', 'https://d/', 'https://e/', 'https://f/']) {
    h = rememberBrowserUrl(h, u);
  }
  assert.deepEqual(h, ['https://f/', 'https://e/', 'https://d/', 'https://a/', 'https://c/']);
  assert.deepEqual(rememberBrowserUrl(['https://a/p'], 'https://a/p#top'), ['https://a/p#top']);
  assert.equal(rememberBrowserUrl(['https://a/#/one'], 'https://a/#/two').length, 2);
});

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
