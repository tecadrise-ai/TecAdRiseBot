/** Pin Zoho accounts-server callback URLs to known DC origins. */

export type ZohoDcHosts = { accounts: string; mail: string; label: string };

export function pinZohoAccountsUrl(
  raw: string,
  dcs: Record<string, ZohoDcHosts>,
  fallbackDc: string
): { dc: string; accounts: string; mail: string } {
  const fbKey = dcs[fallbackDc] ? fallbackDc : Object.keys(dcs)[0] || 'eu';
  const fb = dcs[fbKey];
  const fallback = { dc: fbKey, accounts: fb.accounts, mail: fb.mail };
  const s = String(raw || '').trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return fallback;
    const origin = u.origin;
    for (const [dc, hosts] of Object.entries(dcs)) {
      if (origin === new URL(hosts.accounts).origin) {
        return { dc, accounts: hosts.accounts, mail: hosts.mail };
      }
    }
  } catch {
    /* use fallback */
  }
  return fallback;
}
