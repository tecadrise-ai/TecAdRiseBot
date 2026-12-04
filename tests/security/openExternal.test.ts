import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedExternalUrl, openInDefaultBrowser } from '../../src/lib/openExternal.ts';
import { MAIN_WINDOW_WEB_PREFERENCES } from '../../src/lib/windowPrefs.ts';

test('security: file javascript smb ms-msdt search-ms and UNC never open externally', () => {
  const opened: string[] = [];
  const blocked = ['file:///C:/x', 'javascript:alert(1)', 'smb://server/share', 'ms-msdt:foo', 'search-ms:query', '\\\\server\\x'];
  for (const url of blocked) {
    assert.equal(isAllowedExternalUrl(url), false, url);
    openInDefaultBrowser(url, (u) => opened.push(u));
  }
  assert.deepEqual(opened, []);
});

test('security: https http and mailto are passed to the OS browser', () => {
  const opened: string[] = [];
  openInDefaultBrowser('https://tecadrise.ai', (u) => opened.push(u));
  openInDefaultBrowser('http://127.0.0.1/', (u) => opened.push(u));
  openInDefaultBrowser('mailto:a@b.c', (u) => opened.push(u));
  assert.deepEqual(opened, ['https://tecadrise.ai', 'http://127.0.0.1/', 'mailto:a@b.c']);
});

test('security: main window uses contextIsolation and disables nodeIntegration', () => {
  assert.equal(MAIN_WINDOW_WEB_PREFERENCES.contextIsolation, true);
  assert.equal(MAIN_WINDOW_WEB_PREFERENCES.nodeIntegration, false);
  assert.equal(MAIN_WINDOW_WEB_PREFERENCES.sandbox, false);
});
