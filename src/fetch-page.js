/**
 * GET /api/fetch-page?url=… — tải hộ một trang web công khai cho trang "Dịch, nhập truyện".
 * Trình duyệt không cho app đọc trang của tên miền khác, nên máy chủ tải rồi trả nguyên byte;
 * việc đoán bảng mã và lọc lấy chữ làm ở trình duyệt (public/js/page-text.js).
 *
 * Giới hạn để không thành proxy cho người lạ: chỉ nhận lời gọi từ chính app (header riêng),
 * chỉ trang chữ ở tên miền công khai, có trần dung lượng, thời gian và số lần mỗi phút.
 * Không gửi cookie hay thông tin đăng nhập nào.
 */

export const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15000;
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|onion)$/i;

class PageError extends Error {
  constructor(code, status, upstream) {
    super(code);
    Object.assign(this, { code, status, upstream });
  }
}

/** Kiểm tra địa chỉ (và mọi địa chỉ được chuyển hướng tới). Sai thì ném lỗi BAD_URL. */
export function checkTarget(raw, selfHost = '') {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new PageError('BAD_URL', 400);
  }
  const host = url.hostname.replace(/\.$/, '');
  const isIp = /^[\d.]+$/.test(host) || host.startsWith('[');
  const ok = /^https?:$/.test(url.protocol) && !url.port && !url.username && !url.password && host.includes('.') && !isIp && !PRIVATE_SUFFIX.test(host) && host !== selfHost;
  if (!ok) throw new PageError('BAD_URL', 400);
  url.hash = '';
  return url;
}

async function readLimited(res) {
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new PageError('TOO_BIG', 413);
  if (!res.body) return new Uint8Array();
  const chunks = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new PageError('TOO_BIG', 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

async function loadPage(raw, { selfHost, userAgent, fetcher }) {
  let url = checkTarget(raw, selfHost);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const headers = { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'accept-language': 'vi,zh;q=0.8,en;q=0.6' };
  if (userAgent) headers['user-agent'] = userAgent;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetcher(url.href, { redirect: 'manual', headers, signal });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      url = checkTarget(new URL(location, url).href, selfHost);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      const code = [401, 403, 429, 503].includes(res.status) ? 'BLOCKED' : [404, 410].includes(res.status) ? 'NOT_FOUND' : 'UPSTREAM';
      throw new PageError(code, 502, res.status);
    }
    const type = res.headers.get('content-type') || 'text/html';
    if (!/^\s*(text\/(html|plain)|application\/xhtml\+xml)\b/i.test(type)) {
      await res.body?.cancel().catch(() => {});
      throw new PageError('NOT_TEXT', 415);
    }
    return { url: url.href, type, bytes: await readLimited(res) };
  }
  throw new PageError('UPSTREAM', 502);
}

const fail = (code, status, upstream) =>
  new Response(JSON.stringify({ code, upstream }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** @param {{ FETCH_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> } }} env */
export async function handleFetchPage(request, env = {}, fetcher = (...args) => fetch(...args)) {
  if (request.method !== 'GET') return fail('BAD_METHOD', 405);
  // Header riêng: trang web khác muốn gọi phải qua bước hỏi trước (CORS preflight), mà app không cho phép.
  if (request.headers.get('x-card-studio') !== '1') return fail('NOT_ALLOWED', 403);
  const here = new URL(request.url);
  if (env.FETCH_LIMIT) {
    const { success } = await env.FETCH_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'local' });
    if (!success) return fail('RATE_LIMIT', 429);
  }
  try {
    const page = await loadPage(here.searchParams.get('url') || '', { selfHost: here.hostname, userAgent: request.headers.get('user-agent'), fetcher });
    // octet-stream: trình duyệt không bao giờ hiển thị trang lạ như một trang của app
    return new Response(page.bytes, {
      headers: {
        'content-type': 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'no-store',
        'x-page-url': page.url,
        'x-page-type': page.type.replace(/[^\x20-\x7e]/g, ''),
      },
    });
  } catch (err) {
    if (err instanceof PageError) return fail(err.code, err.status, err.upstream);
    return err?.name === 'TimeoutError' || err?.name === 'AbortError' ? fail('TIMEOUT', 504) : fail('UNREACHABLE', 502);
  }
}
