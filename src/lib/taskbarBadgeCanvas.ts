import { unreadBadgeLabel } from './taskbarBadge';

const BADGE_SIZE = 64;
const BADGE_BG = '#26252d';
const BADGE_BORDER = 'rgba(255, 255, 255, 0.16)';
const BADGE_TEXT = '#fafafa';

/**
 * Renders a crisp, Cursor-style circular unread badge using Chromium's Skia
 * 2D canvas and the OS sans-serif font (Segoe UI on Windows).
 */
export function renderTaskbarBadgeDataUrl(count: number): string | null {
  const label = unreadBadgeLabel(count);
  if (!label) return null;

  const canvas = document.createElement('canvas');
  canvas.width = BADGE_SIZE;
  canvas.height = BADGE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = BADGE_SIZE / 2;
  const cy = BADGE_SIZE / 2;
  const radius = BADGE_SIZE / 2 - 2;

  ctx.clearRect(0, 0, BADGE_SIZE, BADGE_SIZE);

  // Dark charcoal circle matching Cursor's taskbar badge
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = BADGE_BG;
  ctx.fill();

  // Hairline rim so the circle stays distinct on dark taskbars/icons
  ctx.lineWidth = 2;
  ctx.strokeStyle = BADGE_BORDER;
  ctx.stroke();

  const fontSize = label.length <= 1 ? 44 : label.length === 2 ? 34 : 24;
  ctx.font = `600 ${fontSize}px "Segoe UI", "Inter", system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = BADGE_TEXT;
  ctx.textAlign = 'center';

  const metrics = ctx.measureText(label);
  const hasBoxMetrics =
    typeof metrics.actualBoundingBoxAscent === 'number' &&
    typeof metrics.actualBoundingBoxDescent === 'number';
  if (hasBoxMetrics) {
    ctx.textBaseline = 'alphabetic';
    const y = cy + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
    ctx.fillText(label, cx, y);
  } else {
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + fontSize * 0.04);
  }

  return canvas.toDataURL('image/png');
}
