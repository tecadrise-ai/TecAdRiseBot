/**
 * Wrap bare http(s) URLs as CommonMark autolinks (`<https://...>`) so marked
 * does not eat `_` inside paths as emphasis (e.g. mw_realtimeheadlines).
 * Skips fenced/inline code and URLs already in markdown links.
 */
export function wrapBareHttpUrls(md: string): string {
  return String(md || '')
    .split(/(```[\s\S]*?```)/)
    .map((block, i) => {
      if (i % 2 === 1) return block;
      return block
        .split(/(`[^`]*`)/)
        .map((seg, j) => (j % 2 === 1 ? seg : wrapBareHttpUrlsInText(seg)))
        .join('');
    })
    .join('');
}

function wrapBareHttpUrlsInText(s: string): string {
  return s.replace(
    /(?<!\]\()(?<!<)https?:\/\/[^\s<>"'`]+/gi,
    (raw) => {
      const { url, trail } = peelUrlTrail(raw);
      if (!url) return raw;
      return `<${url}>${trail}`;
    }
  );
}

function peelUrlTrail(raw: string): { url: string; trail: string } {
  let url = raw;
  let trail = '';
  while (url.length) {
    const last = url[url.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':') {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const open = (url.match(/\(/g) || []).length;
      const close = (url.match(/\)/g) || []).length;
      if (close > open) {
        trail = last + trail;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trail };
}

/** If the SDK flattened markdown into one line, put structure back. */
export function restoreFlattenedMarkdown(raw: string): string {
  const normalized = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // Real line breaks or code fences mean the text is not flattened. Rewriting it would break code
  // ("\n" in strings, "# comment", "a - b", "Console.WriteLine").
  if (normalized.includes('\n') || normalized.includes('```')) return normalized.trim();
  let s = normalized.replace(/\\n/g, '\n');
  s = s.replace(/\s+(#{1,6})\s+/g, '\n\n$1 ');
  s = s.replace(/\s+(- |\* )(?=[A-Za-z0-9*`])/g, '\n$1');
  s = rebuildPipeTables(s);
  s = s.replace(/([A-Za-z0-9)'"])([.!?])(?=[A-Z])/g, '$1$2 ');
  return s.trim();
}

function isSepCell(cell: string): boolean {
  return /^:?-{2,}:?$/.test(cell.replace(/\s/g, ''));
}

function formatTableFromPipes(chunk: string): string {
  const cells = chunk
    .split('|')
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  const sepIdx = cells.findIndex(isSepCell);
  if (sepIdx <= 0) return chunk;
  const cols = sepIdx;
  if (cells.length < cols * 2) return chunk;
  const rows: string[][] = [];
  for (let i = 0; i < cells.length; i += cols) {
    const row = cells.slice(i, i + cols);
    if (!row.length) continue;
    while (row.length < cols) row.push('');
    rows.push(row.slice(0, cols));
  }
  if (rows.length < 2) return chunk;
  return '\n\n' + rows.map((r) => '| ' + r.join(' | ') + ' |').join('\n') + '\n\n';
}

function rebuildPipeTables(s: string): string {
  const sep = /\|[\t ]*:?-{2,}:?[\t ]*(?:\|[\t ]*:?-{2,}:?[\t ]*)+\|/;
  const m = sep.exec(s);
  if (!m || m.index == null) return s;

  let start = m.index;
  while (start > 0) {
    const prev = s.lastIndexOf('|', start - 1);
    if (prev < 0) break;
    const between = s.slice(prev + 1, start);
    if (between.includes('\n\n')) break;
    if (between.length > 280) break;
    if (/^\s*[-*]\s/.test(between) || /^\s*#{1,6}\s/.test(between)) break;
    start = prev;
  }

  let end = m.index + m[0].length;
  while (end < s.length) {
    const next = s.indexOf('|', end);
    if (next < 0) break;
    const between = s.slice(end, next);
    if (between.includes('\n\n')) break;
    if (between.length > 280) break;
    if (/^\s*[-*]\s/.test(between) || /^\s*#{1,6}\s/.test(between)) break;
    end = next + 1;
  }

  const chunk = s.slice(start, end);
  const formatted = formatTableFromPipes(chunk);
  if (formatted === chunk) return s;
  return s.slice(0, start) + formatted + s.slice(end);
}
