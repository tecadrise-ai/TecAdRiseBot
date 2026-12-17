import assert from 'node:assert/strict';
import test from 'node:test';
import { githubContentsApiPath } from '../../src/lib/githubContents.ts';

test('githubContentsApiPath stays under /contents and rejects traversal', () => {
  assert.equal(
    githubContentsApiPath('acme', 'app', 'src/index.ts'),
    '/repos/acme/app/contents/src/index.ts'
  );
  assert.equal(githubContentsApiPath('acme', 'app', '../../../../user'), null);
  assert.equal(githubContentsApiPath('acme', 'app', 'foo?ref=main'), null);
  assert.equal(githubContentsApiPath('acme', 'app', ''), null);
});
