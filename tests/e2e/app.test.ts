import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const electronPath = require('electron') as string;
const logs = path.join(root, 'tests', 'e2e', 'logs');
const profileDir = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'TecAdRiseBot-e2e');
const mainJs = path.join(root, 'dist-electron', 'main.js');
const SECRET_MASK = '**************************';

fs.mkdirSync(logs, { recursive: true });

function stamp() {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function shotName(label: string) {
  return path.join(logs, `${label.replace(/[^\w-]+/g, '_').slice(0, 60)}_${stamp()}.png`);
}

let app: ElectronApplication;
let page: Page;
const pageErrors: string[] = [];
let currentName = 'e2e';
let failed = false;

before(async () => {
  assert.equal(fs.existsSync(mainJs), true, 'dist-electron/main.js missing; run vite build first');
  fs.rmSync(profileDir, { recursive: true, force: true });
  app = await electron.launch({
    executablePath: electronPath,
    args: [mainJs],
    cwd: root,
    env: { ...process.env, TECADRISE_PROFILE: 'e2e', VITE_DEV_SERVER_URL: '' },
    timeout: 30_000,
  });
  page = await app.firstWindow({ timeout: 30_000 });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.locator('.sidebar').waitFor({ timeout: 20_000 });
});

beforeEach((t) => {
  failed = false;
  currentName = String(t.name || 'e2e');
});

afterEach(async () => {
  if (failed && page) {
    await page.screenshot({ path: shotName(currentName), fullPage: true }).catch(() => undefined);
  }
});

after(async () => {
  if (app) await app.close();
});

test('e2e: app starts and shows the main window', async () => {
  try {
    const title = await page.title();
    assert.match(title, /TecAdRiseBot/);
    const winTitle = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return w ? w.getTitle() : '';
    });
    assert.match(winTitle, /TecAdRiseBot/);
    assert.deepEqual(pageErrors, []);
  } catch (e) {
    failed = true;
    throw e;
  }
});

test('e2e: create an agent and it appears in the sidebar', async () => {
  try {
    await page.getByTestId('new-agent').click();
    await page.getByRole('button', { name: 'Agent settings' }).click();
    const name = page.getByTestId('agent-name-input');
    await name.waitFor({ timeout: 10_000 });
    await name.fill('E2E Demo');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.sidebar .agent-name', { hasText: 'E2E Demo' }).waitFor({ timeout: 10_000 });
    await page.locator('.modal-footer .text-btn').filter({ hasText: 'Close' }).click();
    await page.locator('.modal-backdrop').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
    await page.screenshot({ path: shotName('after-create-agent'), fullPage: true });
  } catch (e) {
    failed = true;
    throw e;
  }
});

test('e2e: settings never shows a raw key', async () => {
  try {
    const canary = `sk-e2eCANARY${randomBytes(6).toString('hex')}`;
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.locator('.modal-backdrop').waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => undefined);
    await page.locator('button[title="Settings"]').click({ timeout: 10_000 });
    await page.getByRole('button', { name: 'API Keys', exact: true }).click();
    const row = page.locator('.keys-table tbody tr').filter({ hasText: 'CURSOR_SDK_API_KEY' }).first();
    await row.locator('input').first().fill(canary);
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.settings-modal .status').filter({ hasText: 'CURSOR_SDK_API_KEY saved.' }).waitFor({ timeout: 10_000 });
    await page.locator('.settings-modal .modal-close').click();
    await page.locator('.settings-modal').waitFor({ state: 'hidden', timeout: 5_000 });
    await page.locator('button[title="Settings"]').click({ timeout: 10_000 });
    await page.getByRole('button', { name: 'API Keys', exact: true }).click();
    const settings = page.locator('.settings-modal');
    await settings.waitFor();
    const text = await settings.innerText();
    assert.equal(text.includes(canary), false, 'raw canary must not appear in Settings text');
    assert.equal(/sk-[A-Za-z0-9]/.test(text), false);
    assert.equal(/hf_[A-Za-z0-9]/.test(text), false);
    const cursorRow = settings.locator('.keys-table tbody tr').filter({ hasText: 'CURSOR_SDK_API_KEY' }).first();
    await assert.equal(await cursorRow.locator('input').first().getAttribute('placeholder'), SECRET_MASK);
    await assert.equal(await cursorRow.locator('input').first().inputValue(), '');
    await assert.equal(await cursorRow.getByRole('button', { name: 'Remove' }).isEnabled(), true);
  } catch (e) {
    failed = true;
    throw e;
  }
});
