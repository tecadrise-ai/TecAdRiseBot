import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { wrapBareHttpUrls } from '../../src/lib/markdown.ts';

describe('wrapBareHttpUrls', () => {
  it('wraps a bare URL so underscores are not parsed as emphasis', () => {
    const s = wrapBareHttpUrls(
      'Feed: https://feeds.content.dowjones.io/public/rss/mw_realtimeheadlines'
    );
    assert.equal(
      s,
      'Feed: <https://feeds.content.dowjones.io/public/rss/mw_realtimeheadlines>'
    );
  });

  it('leaves markdown links and code spans alone', () => {
    const s = wrapBareHttpUrls(
      'See [docs](https://example.com/a_b) and `https://skip.example/x_y` and https://ok.example/z_w.'
    );
    assert.equal(
      s,
      'See [docs](https://example.com/a_b) and `https://skip.example/x_y` and <https://ok.example/z_w>.'
    );
  });

  it('does not rewrite URLs inside fenced code', () => {
    const s = wrapBareHttpUrls('```\ncurl https://example.com/a_b\n```\nthen https://example.com/c_d');
    assert.equal(s, '```\ncurl https://example.com/a_b\n```\nthen <https://example.com/c_d>');
  });
});
