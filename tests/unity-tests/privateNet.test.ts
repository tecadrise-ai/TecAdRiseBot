import assert from 'node:assert/strict';
import test from 'node:test';
import { isBlockedProxyHostname, isPrivateOrLocalIp, isPublicHttpUrl } from '../../src/lib/privateNet.ts';
import { pinZohoAccountsUrl } from '../../src/lib/zohoAccounts.ts';

test('private and loopback IPs are blocked for the image proxy', () => {
  for (const ip of ['127.0.0.1', '10.0.0.8', '192.168.1.1', '172.16.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateOrLocalIp(ip), true, ip);
  }
  assert.equal(isPrivateOrLocalIp('8.8.8.8'), false);
  assert.equal(isBlockedProxyHostname('localhost'), true);
  assert.equal(isBlockedProxyHostname('metadata.google.internal'), true);
  assert.equal(isBlockedProxyHostname('fda.gov'), false);
  assert.equal(isPublicHttpUrl('https://lh3.googleusercontent.com/a.png'), true);
  assert.equal(isPublicHttpUrl('http://127.0.0.1/x.png'), false);
  assert.equal(isPublicHttpUrl('https://192.168.0.5/x.png'), false);
});

test('pinZohoAccountsUrl only keeps known DC origins', () => {
  const dcs = {
    eu: { accounts: 'https://accounts.zoho.eu', mail: 'https://mail.zoho.eu', label: 'EU' },
    com: { accounts: 'https://accounts.zoho.com', mail: 'https://mail.zoho.com', label: 'US' },
  };
  assert.equal(pinZohoAccountsUrl('https://accounts.zoho.eu/', dcs, 'com').dc, 'eu');
  assert.equal(pinZohoAccountsUrl('https://evil.example/oauth', dcs, 'eu').accounts, 'https://accounts.zoho.eu');
  assert.equal(pinZohoAccountsUrl('http://accounts.zoho.eu', dcs, 'eu').accounts, 'https://accounts.zoho.eu');
});
