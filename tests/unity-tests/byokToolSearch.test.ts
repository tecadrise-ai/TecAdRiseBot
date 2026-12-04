import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBridgedTool, searchBridgedTools, type SearchableTool } from '../../src/lib/byokToolSearch.ts';

const tools: SearchableTool[] = [
  {
    server: 'github',
    name: 'list_repos',
    openaiName: 'github__list_repos',
    description: '[github] List GitHub repositories',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    server: 'playwright',
    name: 'browser_navigate',
    openaiName: 'playwright__browser_navigate',
    description: '[playwright] Open a URL',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
  },
  {
    server: 'fal',
    name: 'run',
    openaiName: 'fal__run',
    description: '[fal] Run a Fal model',
    inputSchema: { type: 'object', properties: { model: { type: 'string' } } },
  },
];

describe('searchBridgedTools', () => {
  it('finds github by word and includes catalog size', () => {
    const r = searchBridgedTools(tools, 'github repos');
    assert.equal(r.catalog, 3);
    assert.ok(r.servers.includes('github'));
    assert.equal(r.hits[0]?.name, 'github__list_repos');
  });

  it('empty query still returns hits from the live catalog', () => {
    const r = searchBridgedTools(tools, '');
    assert.equal(r.hits.length, 3);
    assert.ok(r.hits.some((h) => h.server === 'playwright'));
  });
});

describe('resolveBridgedTool', () => {
  it('resolves openaiName and unique short name', () => {
    assert.equal(resolveBridgedTool(tools, 'fal__run')?.name, 'run');
    assert.equal(resolveBridgedTool(tools, 'list_repos')?.server, 'github');
    assert.equal(resolveBridgedTool(tools, 'nope'), null);
  });
});
