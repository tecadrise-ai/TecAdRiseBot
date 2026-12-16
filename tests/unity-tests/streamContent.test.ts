import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keepLiveContent, mergeLiveMessages } from '../../src/lib/streamContent.ts';

describe('keepLiveContent', () => {
  it('does not replace existing text with empty or missing deltas', () => {
    assert.equal(keepLiveContent('hello', ''), 'hello');
    assert.equal(keepLiveContent('hello', undefined), 'hello');
    assert.equal(keepLiveContent('hello', null), 'hello');
  });

  it('keeps the longer live prefix when a DB reload is a stale prefix', () => {
    assert.equal(keepLiveContent('hello world', 'hello'), 'hello world');
    assert.equal(keepLiveContent('abc', 'abcd'), 'abcd');
  });
});

describe('mergeLiveMessages', () => {
  it('preserves in-memory streaming content over an empty DB row', () => {
    const db = [{ id: 'a', content: '', meta: null }];
    const live = [{ id: 'a', content: 'thinking…', meta: '{"used":["Read"]}' }];
    const merged = mergeLiveMessages(db, live, true);
    assert.equal(merged[0]?.content, 'thinking…');
    assert.equal(merged[0]?.meta, '{"used":["Read"]}');
  });

  it('uses DB rows when the turn is not live', () => {
    const db = [{ id: 'a', content: 'done', meta: null }];
    const live = [{ id: 'a', content: 'thinking…', meta: null }];
    assert.equal(mergeLiveMessages(db, live, false)[0]?.content, 'done');
  });
});
