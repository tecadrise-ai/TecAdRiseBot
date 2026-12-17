import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readImageFileIfInside } from '../../src/lib/safeReadImage.ts';
import { normalizeAgentId } from '../../src/lib/safeFsPath.ts';

test('readImageFileIfInside only reads image files under cwd', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'img-cwd-'));
  const inside = path.join(cwd, 'generated', 'ok.png');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, Buffer.from('89504e47', 'hex'));
  const outside = path.join(os.tmpdir(), `img-out-${Date.now()}.png`);
  fs.writeFileSync(outside, Buffer.from('89504e47', 'hex'));
  try {
    assert.ok(readImageFileIfInside(cwd, inside));
    assert.ok(readImageFileIfInside(cwd, path.join('generated', 'ok.png')));
    assert.equal(readImageFileIfInside(cwd, outside), null);
    assert.equal(readImageFileIfInside(cwd, '\\\\server\\share\\x.png'), null);
    assert.equal(readImageFileIfInside(cwd, path.join(cwd, 'notes.md')), null);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('normalizeAgentId rejects path separators and parent segments', () => {
  assert.equal(normalizeAgentId('agt-1'), 'agt-1');
  assert.equal(normalizeAgentId('..\\Windows'), null);
  assert.equal(normalizeAgentId('/etc/passwd'), null);
  assert.equal(normalizeAgentId('a/b'), null);
  assert.equal(normalizeAgentId(''), null);
});
