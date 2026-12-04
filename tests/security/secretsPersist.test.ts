import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-secrets-'));

const electron = {
  app: { getPath: () => userData, isPackaged: false, setAppUserModelId() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8'),
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

const secrets = await import('../../electron/secrets.ts');

test('security: without OS encryption secrets.bin is not written in plaintext', () => {
  secrets.resetSecretsCache();
  const canary = `CANARY_PLAIN_${Date.now()}`;
  const result = secrets.saveApiKey(canary);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /encryption is not available/i);
  const dest = path.join(userData, 'secrets.bin');
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.existsSync(dest + '.tmp'), false);
  if (fs.existsSync(userData)) {
    const blob = fs.readdirSync(userData).map((n) => fs.readFileSync(path.join(userData, n), 'utf8')).join('\n');
    assert.equal(blob.includes(canary), false);
  }
  fs.rmSync(userData, { recursive: true, force: true });
});
