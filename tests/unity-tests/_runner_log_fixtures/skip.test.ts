import { test } from 'node:test';

test('fixture skip', { skip: true }, () => {
  throw new Error('must not run');
});
