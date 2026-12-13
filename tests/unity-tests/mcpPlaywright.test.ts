import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPlaywrightMcpEntry, omitPlaywrightMcp, turnNeedsPlaywright } from '../../src/lib/mcpPlaywright.ts';

describe('mcpPlaywright', () => {
  it('detects playwright by name or npx args', () => {
    assert.equal(isPlaywrightMcpEntry('playwright', { command: 'npx' }), true);
    assert.equal(
      isPlaywrightMcpEntry('browser', { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }),
      true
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

  it('omits playwright unless the name is in the keep list', () => {
    const servers = {
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
      github: { url: 'https://example.com/mcp' },
    };
    assert.deepEqual(Object.keys(omitPlaywrightMcp(servers)).sort(), ['github']);
    assert.deepEqual(Object.keys(omitPlaywrightMcp(servers, ['playwright'])).sort(), ['github', 'playwright']);
  });
});
