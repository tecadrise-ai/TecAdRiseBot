import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bundledDefaultsCandidates,
  copyTree,
  resolveBundledDefaultsDir,
  seedBundledSkills,
} from '../../src/lib/seedSkills.ts';

function tmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tar-seed-${label}-`));
}

describe('bundledDefaultsCandidates', () => {
  it('lists app root and extraResources defaults', () => {
    assert.deepEqual(bundledDefaultsCandidates({ appRoot: 'C:\\app', resourcesPath: 'C:\\resources' }), [
      path.join('C:\\app', 'defaults'),
      path.join('C:\\resources', 'defaults'),
    ]);
  });
});

describe('resolveBundledDefaultsDir', () => {
  it('picks the first tree that has skills', () => {
    const a = tmpDir('a');
    const b = tmpDir('b');
    fs.mkdirSync(path.join(b, 'defaults', 'skills'), { recursive: true });
    assert.equal(
      resolveBundledDefaultsDir([path.join(a, 'defaults'), path.join(b, 'defaults')]),
      path.join(b, 'defaults')
    );
  });
});

describe('seedBundledSkills', () => {
  it('copies missing skill folders and skips ones that already have SKILL.md', () => {
    const src = tmpDir('src');
    const dest = tmpDir('dest');
    fs.mkdirSync(path.join(src, 'tecadrisebot'));
    fs.writeFileSync(path.join(src, 'tecadrisebot', 'SKILL.md'), '# host\n');
    fs.mkdirSync(path.join(src, 'memory-management'));
    fs.writeFileSync(path.join(src, 'memory-management', 'SKILL.md'), '# mem\n');
    fs.mkdirSync(path.join(dest, 'memory-management'));
    fs.writeFileSync(path.join(dest, 'memory-management', 'SKILL.md'), '# keep\n');
    fs.writeFileSync(path.join(dest, 'README.md'), 'skills\n');

    const seeded = seedBundledSkills(src, dest);
    assert.deepEqual(seeded, ['tecadrisebot']);
    assert.equal(fs.readFileSync(path.join(dest, 'tecadrisebot', 'SKILL.md'), 'utf8'), '# host\n');
    assert.equal(fs.readFileSync(path.join(dest, 'memory-management', 'SKILL.md'), 'utf8'), '# keep\n');
  });

  it('returns empty when the bundled skills tree is missing', () => {
    assert.deepEqual(seedBundledSkills(path.join(tmpDir('none'), 'skills'), tmpDir('out')), []);
  });
});

describe('copyTree', () => {
  it('copies nested files with read/write', () => {
    const src = tmpDir('tree-src');
    const dest = path.join(tmpDir('tree-dest'), 'out');
    fs.mkdirSync(path.join(src, 'nested'));
    fs.writeFileSync(path.join(src, 'nested', 'a.md'), 'a');
    copyTree(src, dest);
    assert.equal(fs.readFileSync(path.join(dest, 'nested', 'a.md'), 'utf8'), 'a');
  });
});
