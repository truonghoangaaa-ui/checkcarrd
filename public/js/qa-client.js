/**
 * Gọi kiểm định ở luồng nền. Nhiều yêu cầu dồn dập chỉ chạy lần mới nhất.
 * Trình duyệt không hỗ trợ module worker thì chạy thẳng trên trang.
 */
import { runFullQaAudit } from './qa-engine.js';

export function createQaClient({ onResult, onError }) {
  let worker = null;
  let broken = false;
  let seq = 0;
  let busy = false;
  let next = null;

  const finish = (card, qa) => {
    busy = false;
    onResult(card, qa, { stale: Boolean(next) });
    pump();
  };

  const inline = (card) => {
    // nhường một nhịp để giao diện kịp vẽ trạng thái "đang kiểm tra"
    setTimeout(() => {
      try {
        finish(card, runFullQaAudit(card));
      } catch (err) {
        busy = false;
        onError(err);
        pump();
      }
    }, 20);
  };

  const pump = () => {
    if (busy || !next) return;
    const card = next;
    next = null;
    busy = true;
    if (broken) return inline(card);
    try {
      worker ??= new Worker(new URL('./qa-worker.js', import.meta.url), { type: 'module' });
      const mine = ++seq;
      worker.onmessage = ({ data }) => {
        if (data.seq !== mine) return;
        if (data.error) {
          busy = false;
          onError(new Error(data.error));
          pump();
        } else finish(card, data.qa);
      };
      worker.onerror = () => {
        broken = true;
        worker?.terminate();
        worker = null;
        inline(card);
      };
      const { avatarUrl, ...payload } = card;
      worker.postMessage({ seq: mine, card: payload });
    } catch {
      broken = true;
      inline(card);
    }
  };

  return {
    request(card) {
      next = card;
      pump();
    },
    get busy() {
      return busy;
    },
  };
}
