/** URLs the host may pass to the OS browser. javascript:, file:, smb:, and UNC paths are not allowed. */
export function isAllowedExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^mailto:/i.test(url);
}

export function openInDefaultBrowser(url: string, openExternal: (url: string) => void): void {
  if (!isAllowedExternalUrl(url)) return;
  openExternal(url);
}
