import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { memo, useLayoutEffect, useRef } from 'react';
import { restoreFlattenedMarkdown, wrapBareHttpUrls } from '../lib/markdown';
import { rewriteMarkdownImages } from '../lib/rewriteChatImages';

marked.setOptions({ gfm: true, breaks: true });

function suggestedName(img: HTMLImageElement): string {
  const alt = (img.getAttribute('alt') || '').replace(/[<>:"/\\|?*]+/g, '_').trim();
  if (alt && /\.(png|jpe?g|gif|webp|bmp)$/i.test(alt)) return alt.slice(0, 80);
  if (alt) return `${alt.slice(0, 60)}.png`;
  try {
    const u = new URL(img.src);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(last)) return last.slice(0, 80);
  } catch {
    /* ignore */
  }
  return 'image.png';
}

async function imageToBase64(img: HTMLImageElement): Promise<string> {
  const src = img.currentSrc || img.src;
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Could not read image (${res.status})`);
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    bin += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function wrapChatImages(root: HTMLElement): void {
  root.querySelectorAll('img').forEach((img) => {
    if (img.closest('.chat-image-wrap')) return;
    const wrap = document.createElement('span');
    wrap.className = 'chat-image-wrap';
    img.replaceWith(wrap);
    wrap.appendChild(img);
    const bar = document.createElement('span');
    bar.className = 'chat-image-actions';
    bar.innerHTML =
      '<button type="button" data-img-act="copy" title="Copy image">Copy</button>' +
      '<button type="button" data-img-act="save" title="Download image">Save</button>';
    wrap.appendChild(bar);
  });
}

export const MarkdownBody = memo(function MarkdownBody({
  text,
  className,
  agentId,
  userDataPath,
}: {
  text: string;
  className?: string;
  agentId?: string;
  userDataPath?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const clean = wrapBareHttpUrls(restoreFlattenedMarkdown(text).replace(/\n{3,}/g, '\n\n'));
  const withImgs = rewriteMarkdownImages(clean, { agentId, userDataPath });
  const html = DOMPurify.sanitize(String(marked.parse(withImgs)), {
    ADD_TAGS: ['img'],
    ADD_ATTR: ['src', 'alt', 'title'],
    ALLOWED_URI_REGEXP:
      /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|data|tecimg):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  })
    .replace(/<h[1-6](\s[^>]*)?>/gi, '<p class="md-heading">')
    .replace(/<\/h[1-6]>/gi, '</p>');

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (el) wrapChatImages(el);
  }, [html]);

  return (
    <div
      ref={rootRef}
      className={['md-body', className].filter(Boolean).join(' ')}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const t = e.target as HTMLElement | null;
        const act = t?.closest?.('[data-img-act]') as HTMLElement | null;
        if (act) {
          e.preventDefault();
          e.stopPropagation();
          const wrap = act.closest('.chat-image-wrap');
          const img = wrap?.querySelector('img');
          if (!(img instanceof HTMLImageElement)) return;
          const kind = act.getAttribute('data-img-act');
          void imageToBase64(img)
            .then((dataBase64) => {
              if (kind === 'copy') return window.tecapi.chat.copyImage(dataBase64);
              return window.tecapi.chat.saveImage({ dataBase64, name: suggestedName(img) });
            })
            .then((r) => {
              if (r && r.ok === false && r.error) act.title = r.error;
              else if (kind === 'copy') {
                act.textContent = 'Copied';
                window.setTimeout(() => {
                  act.textContent = 'Copy';
                }, 1200);
              }
            })
            .catch((err) => {
              act.title = err instanceof Error ? err.message : String(err);
            });
          return;
        }
        if (t instanceof HTMLImageElement) {
          e.preventDefault();
          e.stopPropagation();
          t.classList.toggle('zoomed');
          t.closest('.chat-image-wrap')?.classList.toggle('zoomed', t.classList.contains('zoomed'));
          return;
        }
        const a = t?.closest?.('a');
        if (!a) return;
        const href = a.getAttribute('href') || '';
        if (href.startsWith('#')) return;
        e.preventDefault();
        if (/^https?:/i.test(href) || /^mailto:/i.test(href)) void window.tecapi.app.openExternal(href);
      }}
    />
  );
});
