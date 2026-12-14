/**
 * Chuẩn bị ảnh nền PNG cho card (chạy trong trình duyệt):
 *  - Ảnh PNG + "giữ nguyên kích thước" → dùng nguyên byte gốc (không nén lại, không mất chất lượng).
 *  - Ảnh khác (JPG/WebP/GIF…) hoặc cần đổi kích thước → vẽ lại qua canvas → PNG.
 *  - Không có ảnh → tự tạo ảnh bìa (gradient + tên nhân vật).
 */
import { isPng } from './png-card.js';

export const SIZE_PRESETS = {
  original: null,
  '400x600': [400, 600],
  '512x768': [512, 768],
  '768x1152': [768, 1152],
  '1024x1536': [1024, 1536],
};

export async function blobToBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Không đọc được ảnh (định dạng không hỗ trợ?).'));
    };
    img.src = url;
  });
}

function canvasToPngBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (b) => (b ? resolve(await blobToBytes(b)) : reject(new Error('Canvas không xuất được PNG.'))), 'image/png');
  });
}

function hashHue(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}

/** Ảnh bìa tự tạo khi card chưa có ảnh. */
export function drawPlaceholderCover(canvas, { name = 'Character', subtitle = '' } = {}) {
  const ctx = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  const hue = hashHue(name);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue}, 45%, 22%)`);
  g.addColorStop(1, `hsl(${(hue + 40) % 360}, 55%, 9%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(212, 168, 83, 0.55)';
  ctx.lineWidth = Math.max(2, w / 200);
  const pad = w * 0.06;
  ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

  const initials = [...String(name).trim()].filter((c) => /\p{L}|\p{N}/u.test(c)).slice(0, 2).join('').toUpperCase() || 'ST';
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.font = `700 ${Math.round(w * 0.42)}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, w / 2, h * 0.42);

  const fit = (text, maxPx, weight) => {
    let size = maxPx;
    do {
      ctx.font = `${weight} ${size}px system-ui, "Segoe UI", sans-serif`;
      size -= 2;
    } while (ctx.measureText(text).width > w - pad * 3 && size > 10);
  };
  ctx.fillStyle = '#f3e6c8';
  fit(name, Math.round(w * 0.09), 700);
  ctx.fillText(name, w / 2, h * 0.78);
  if (subtitle) {
    ctx.fillStyle = 'rgba(243, 230, 200, 0.7)';
    fit(subtitle, Math.round(w * 0.04), 400);
    ctx.fillText(subtitle, w / 2, h * 0.84);
  }
}

/**
 * @param {{ source: Blob|null, size: keyof SIZE_PRESETS, fit: 'cover'|'contain', name: string, subtitle?: string }} opts
 * @returns {Promise<{ bytes: Uint8Array, width: number, height: number, reencoded: boolean }>}
 */
export async function prepareCardImage({ source = null, size = 'original', fit = 'cover', name = 'Character', subtitle = '' }) {
  const preset = SIZE_PRESETS[size] ?? null;
  if (source) {
    const raw = await blobToBytes(source);
    const img = await loadImage(source);
    if (!preset && isPng(raw)) {
      return { bytes: raw, width: img.naturalWidth, height: img.naturalHeight, reencoded: false };
    }
    const [w, h] = preset || [img.naturalWidth, img.naturalHeight];
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const scale = fit === 'contain' ? Math.min(w / img.naturalWidth, h / img.naturalHeight) : Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    if (fit === 'contain') {
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return { bytes: await canvasToPngBytes(canvas), width: w, height: h, reencoded: true };
  }
  const [w, h] = preset || SIZE_PRESETS['512x768'];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  drawPlaceholderCover(canvas, { name, subtitle });
  return { bytes: await canvasToPngBytes(canvas), width: w, height: h, reencoded: true };
}
