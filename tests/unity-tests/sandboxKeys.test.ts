import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildKeysEnv, KEYS_ENV_PATH } from '../../electron/sandboxKeys.ts';

describe('keys.env content', () => {
  const env = { OPENROUTER_API_KEY: 'sk-or-1', FAL_KEY: "a'b", UNPICKED: 'canary-unpicked' };

  it('uses each secrets.bin name as the env name, values single-quoted', () => {
    const r = buildKeysEnv(['OPENROUTER_API_KEY', 'FAL_KEY'], env);
    assert.equal(r.content, "OPENROUTER_API_KEY='sk-or-1'\nFAL_KEY='a'\\''b'\n");
  });

  it('writes only picked keys', () => {
    const r = buildKeysEnv(['FAL_KEY'], env);
    assert.equal(r.content.includes('canary-unpicked'), false);
    assert.equal(r.content.includes('sk-or-1'), false);
  });

  it('is empty when nothing is picked', () => {
    assert.equal(buildKeysEnv([], env).content, '');
  });

  it('skips picked keys that no longer exist and reports them', () => {
    const r = buildKeysEnv(['FAL_KEY', 'GONE'], env);
    assert.deepEqual(r.missing, ['GONE']);
    assert.equal(r.content, "FAL_KEY='a'\\''b'\n");
  });

  it('never writes a name that is not a valid env name', () => {
    const r = buildKeysEnv(['bad name;rm'], { 'bad name;rm': 'x' });
    assert.equal(r.content, '');
    assert.deepEqual(r.missing, ['bad name;rm']);
  });

  it('writes each key once', () => {
    assert.equal(buildKeysEnv(['FAL_KEY', 'FAL_KEY'], env).content, "FAL_KEY='a'\\''b'\n");
  });

  it('writes to /workspace/.sbx/keys.env', () => {
    assert.equal(KEYS_ENV_PATH, '/workspace/.sbx/keys.env');
  });
});
