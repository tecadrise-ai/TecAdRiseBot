import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens,
  fmtByokInputBreak,
  measureByokInput,
  parseByokInputBreak,
} from '../../src/lib/usage.ts';

describe('estimateTokens', () => {
  it('uses char/4', () => {
    assert.equal(estimateTokens(0), 0);
    assert.equal(estimateTokens(4000), 1000);
  });
});

describe('measureByokInput', () => {
  it('puts the tool JSON in tools not system', () => {
    const b = measureByokInput('abcd'.repeat(100), [{ type: 'function', function: { name: 'x'.repeat(400) } }], [
      { role: 'user', content: 'hi' },
    ]);
    assert.equal(b.toolCount, 1);
    assert.ok(b.tools > b.system);
    assert.ok(b.user > 0);
    assert.match(fmtByokInputBreak(b), /est sys /);
    assert.match(fmtByokInputBreak(b), /tools /);
  });
});

describe('parseByokInputBreak', () => {
  it('reads meta.byokInput', () => {
    const b = parseByokInputBreak(JSON.stringify({ byokInput: { system: 10, tools: 20, user: 5, toolCount: 3 } }));
    assert.deepEqual(b, { system: 10, tools: 20, user: 5, toolCount: 3 });
  });
});
