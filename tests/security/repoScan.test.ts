import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const ALLOW = [
  { file: 'docs/control-plane.md', reason: 'documents bind 127.0.0.1' },
  { file: 'docs/RELEASE.md', reason: 'example 0.0.0.0 not a host' },
  { file: 'electron/chatImages.ts', reason: 'Chrome User-Agent version looks like an IPv4' },
  { file: 'src/components/ChatView.tsx', reason: 'SVG path numbers look like an IPv4' },
];

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

test('security: tracked files contain no env secrets.bin pem key pfx', () => {
  const files = git(['ls-files']).split(/\r?\n/).filter(Boolean);
  const bad = files.filter((f) => {
    const base = path.posix.basename(f.replace(/\\/g, '/'));
    return base === '.env' || base === 'secrets.bin' || /\.pem$/i.test(base) || /\.key$/i.test(base) || /\.pfx$/i.test(base);
  });
  assert.deepEqual(bad, []);
});

test('security: tracked files have no unexpected IPv4 or key material', () => {
  const patterns = [
    String.raw`sk-[A-Za-z0-9]{20,}`,
    String.raw`ghp_[A-Za-z0-9]{30,}`,
    String.raw`AKIA[0-9A-Z]{16}`,
    String.raw`xox[bp]-`,
    String.raw`-----BEGIN .*PRIVATE KEY-----`,
  ];
  for (const p of patterns) {
    let out = '';
    try {
      out = git(['grep', '-nE', p]);
    } catch {
      out = '';
    }
    assert.equal(out.trim(), '', p);
  }
  let ip = '';
  try {
    ip = git(['grep', '-nE', String.raw`\b([0-9]{1,3}\.){3}[0-9]{1,3}\b`]);
  } catch {
    ip = '';
  }
  const leftover = ip
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((line) => !/\b127\.0\.0\.1\b/.test(line) && !/\b0\.0\.0\.0\b/.test(line))
    .filter((line) => {
      const file = line.split(':')[0] || '';
      return !ALLOW.some((a) => file.replace(/\\/g, '/').includes(a.file));
    });
  assert.equal(leftover.join('\n'), '');
});
