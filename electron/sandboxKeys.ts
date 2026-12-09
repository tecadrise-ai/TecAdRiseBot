// Allowed keys for an agent's sandbox: the keys.env file written into the VM.
// Each secrets.bin name is already a valid env name, so it is used as-is.
// Only names cross to the renderer; values are read in the main process and go only into keys.env.

export const KEYS_ENV_PATH = '/workspace/.sbx/keys.env';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function shellQuote(v: string): string {
  return `'${String(v).replace(/'/g, `'\\''`)}'`;
}

/** Builds `source`-able NAME='value' lines for the picked secret names only. */
export function buildKeysEnv(picked: string[], env: Record<string, string>): { content: string; missing: string[] } {
  const missing: string[] = [];
  const lines: string[] = [];
  for (const name of new Set(picked)) {
    const v = env[name];
    if (!ENV_NAME.test(name) || v === undefined || v === '') {
      missing.push(name);
      continue;
    }
    lines.push(`${name}=${shellQuote(v)}`);
  }
  return { content: lines.length ? `${lines.join('\n')}\n` : '', missing };
}
