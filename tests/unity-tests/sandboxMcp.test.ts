import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { certToPem, checkSandboxUrl, normalizeFingerprint } from '../../electron/sandboxMcp.ts';

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');

describe('normalizeFingerprint', () => {
  it('accepts the sandbox-mcp format with sha256: prefix', () => {
    assert.equal(normalizeFingerprint(`sha256:${FP}`), FP);
  });
  it('accepts lowercase, spaces and no colons', () => {
    assert.equal(normalizeFingerprint(`  ${FP.toLowerCase()}  `), FP);
    assert.equal(normalizeFingerprint(FP.replace(/:/g, '')), FP);
  });
  it('rejects short or non-hex values', () => {
    assert.equal(normalizeFingerprint('sha256:AB:CD'), '');
    assert.equal(normalizeFingerprint(FP.replace('00', 'ZZ')), '');
    assert.equal(normalizeFingerprint(''), '');
  });
});

describe('checkSandboxUrl', () => {
  it('accepts https on any host', () => {
    const r = checkSandboxUrl('https://sandbox.example.com:8765/mcp');
    assert.equal(r.ok, true);
  });
  it('accepts plain http only on loopback', () => {
    assert.equal(checkSandboxUrl('http://127.0.0.1:8765/mcp').ok, true);
    assert.equal(checkSandboxUrl('http://localhost:8765/mcp').ok, true);
    assert.equal(checkSandboxUrl('http://[::1]:8765/mcp').ok, true);
  });
  it('rejects plain http to a remote host', () => {
    const r = checkSandboxUrl('http://sandbox.example.com:8765/mcp');
    assert.equal(r.ok, false);
    assert.match(String(r.error), /https/i);
  });
  it('rejects other schemes and garbage', () => {
    assert.equal(checkSandboxUrl('ftp://127.0.0.1/mcp').ok, false);
    assert.equal(checkSandboxUrl('not a url').ok, false);
    assert.equal(checkSandboxUrl('').ok, false);
  });
});

describe('certToPem', () => {
  it('wraps DER as a PEM certificate with 64-char lines', () => {
    const pem = certToPem(Buffer.alloc(100, 7));
    assert.match(pem, /^-----BEGIN CERTIFICATE-----\n/);
    assert.match(pem, /\n-----END CERTIFICATE-----\n$/);
    const body = pem.split('\n').slice(1, -2);
    assert.ok(body.every((l) => l.length <= 64));
  });
});
