import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPlaywrightMcpEntry, omitPlaywrightMcp, turnNeedsPlaywright } from '../../src/lib/mcpPlaywright.ts';
import { buildPlaywrightExtensionArgs } from '../../electron/playwrightExtensionMcp.ts';

describe('mcpPlaywright', () => {
  it('detects stdio playwright by name or npx args, but never omits HTTP connector', () => {
    assert.equal(isPlaywrightMcpEntry('playwright', { command: 'npx' }), true);
    assert.equal(
      isPlaywrightMcpEntry('browser', { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }),
      true
    );
    assert.equal(
      isPlaywrightMcpEntry('playwright', { type: 'http', url: 'http://127.0.0.1:18771/mcp' }),
      false
    );
    assert.equal(isPlaywrightMcpEntry('github', { url: 'https://example.com/mcp' }), false);
  });

  it('attaches only for interactive browser work, not search or email', () => {
    assert.equal(turnNeedsPlaywright('check my latest email'), false);
    assert.equal(turnNeedsPlaywright('what is the average price of tires'), false);
    assert.equal(turnNeedsPlaywright('search the web for Seat Ibiza'), false);
    assert.equal(turnNeedsPlaywright('Use Playwright to log in to the dashboard'), true);
    assert.equal(turnNeedsPlaywright('open https://example.com and click the submit button'), true);
    assert.equal(turnNeedsPlaywright('fill the form on that page'), true);
  });

  it('omits stdio playwright unless in keep list, while keeping HTTP connector', () => {
    const servers = {
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
      'playwright-http': { type: 'http' as const, url: 'http://127.0.0.1:18771/mcp' },
      github: { url: 'https://example.com/mcp' },
    };
    assert.deepEqual(Object.keys(omitPlaywrightMcp(servers)).sort(), ['github', 'playwright-http']);
    assert.deepEqual(
      Object.keys(omitPlaywrightMcp(servers, ['playwright'])).sort(),
      ['github', 'playwright', 'playwright-http']
    );
  });

  it('builds Playwright Extension HTTP server args with session and optional executable path', () => {
    const basic = buildPlaywrightExtensionArgs({ port: 18771 });
    assert.deepEqual(basic, [
      '-y',
      '@playwright/mcp@latest',
      '--extension',
      '--host',
      '127.0.0.1',
      '--port',
      '18771',
      '--shared-browser-context',
      '--session-name',
      'TecAdRiseBot',
      '--resume-session',
    ]);
    const withBrave = buildPlaywrightExtensionArgs({
      port: 18772,
      sessionName: 'MyBrowser',
      executablePath: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    });
    assert.ok(withBrave.includes('--executable-path'));
    assert.ok(withBrave.includes('C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'));
    assert.ok(withBrave.includes('MyBrowser'));
  });
});
