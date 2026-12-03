import { maxScreenshotChars } from '../shared/model.js';

/** Approximate the visible page without reading form fields, fetching assets, or copying cross-origin content. */
export function snapshot(width: number, height: number): string | undefined {
  try {
    const scale = Math.min(1, 1000 / width, 800 / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);

    const excluded = 'script,style,noscript,iframe,input,textarea,select,canvas,video,svg,[contenteditable],[data-bugsnap-private],[data-bugsnap-widget]';
    const stack: Node[] = [document.documentElement];
    const range = document.createRange();
    for (let count = 0; stack.length && count < 2000; count++) {
      const node = stack.pop();
      if (node instanceof Element) {
        if (node.matches(excluded)) continue;
        const css = getComputedStyle(node);
        if (css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) === 0) continue;
        const rect = node.getBoundingClientRect();
        if (rect.right > 0 && rect.bottom > 0 && rect.left < width && rect.top < height) {
          ctx.fillStyle = css.backgroundColor;
          ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
        }
        for (let i = Math.min(node.childNodes.length, 2000) - 1; i >= 0 && stack.length < 2000; i--) {
          const child = node.childNodes[i];
          if (child) stack.push(child);
        }
      } else if (node instanceof Text && node.parentElement && node.length <= 2000) {
        const css = getComputedStyle(node.parentElement);
        ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
        ctx.fillStyle = css.color;
        ctx.textBaseline = 'middle';
        for (const match of node.data.matchAll(/\S+/g)) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const rect = range.getBoundingClientRect();
          if (rect.width && rect.height && rect.right > 0 && rect.bottom > 0 && rect.left < width && rect.top < height) {
            ctx.fillText(match[0], rect.left, rect.top + rect.height / 2, rect.width);
          }
        }
      }
    }
    const image = canvas.toDataURL('image/jpeg', 0.72);
    if (image.startsWith('data:image/jpeg;base64,') && image.length <= maxScreenshotChars) return image;
  } catch { /* A blocked snapshot does not block the form. */ }
}
