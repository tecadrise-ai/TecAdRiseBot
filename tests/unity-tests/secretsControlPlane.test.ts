import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-secrets-'));

const electron = {
  app: { getPath: () => userData, isPackaged: false, setAppUserModelId() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`plain:${Buffer.from(s, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (b: Buffer) => {
      const asText = b.toString('utf8');
      if (!asText.startsWith('plain:')) throw new Error('bad');
      return Buffer.from(asText.slice(6), 'base64').toString('utf8');
    },
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

const secrets = await import('../../electron/secrets.ts');

describe('controlPlaneToken persistence', () => {
  it('keeps the token after rotate and after unrelated writes', () => {
    secrets.resetSecretsCache();
    const token = secrets.rotateControlPlaneToken();
    assert.match(token, /^tcr_[0-9a-f]{48}$/);
    assert.equal(secrets.getControlPlaneToken(), token);
    assert.equal(secrets.hasControlPlaneToken(), true);

    secrets.writeSecrets({ env: { FOO: 'bar' } });
    assert.equal(secrets.getControlPlaneToken(), token);

    secrets.resetSecretsCache();
    assert.equal(secrets.getControlPlaneToken(), token);

    secrets.revokeControlPlaneToken();
    assert.equal(secrets.getControlPlaneToken(), '');
    assert.equal(secrets.hasControlPlaneToken(), false);
  });
});
