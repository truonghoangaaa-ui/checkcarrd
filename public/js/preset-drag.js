/**
 * Kéo prompt từ nửa này thả sang nửa kia trong danh sách so sánh.
 * File này chỉ lo thao tác chuột và chỉ dẫn trên màn hình; việc chép nằm ở app.js / preset-edit.js.
 */

const WIDE = 800; // hẹp hơn thì hai bên xếp sát nhau, chỉ tính theo thẻ nằm dưới con trỏ

/**
 * @param {HTMLElement} root
 * @param {{ pick: (side: string, id: string) => string[],
 *           describe: (from: string, ids: string[], anchor: object|null) => { text: string, replace: string[], insert: boolean },
 *           drop: (from: string, ids: string[], anchor: object|null) => void }} deps
 *   pick: các prompt sẽ kéo khi bắt đầu từ thẻ này; anchor: { id, after } là thẻ ở bên kia mà con trỏ đang chỉ
 */
export function wirePromptDrag(root, { pick, describe, drop }) {
  let drag = null; // { from, to, ids, duo, tip, spot }

  const clearMarks = () => root.querySelectorAll('.is-target, .drop-before, .drop-after').forEach((el) => el.classList.remove('is-target', 'drop-before', 'drop-after'));
  const cardOf = (side, id) => [...drag.duo.querySelectorAll(`.duo-card[data-side="${side}"]`)].find((c) => c.dataset.id === id);

  function finish() {
    if (!drag) return;
    clearMarks();
    drag.tip.remove();
    drag.duo.removeAttribute('data-drag');
    document.body.classList.remove('is-dragging-prompt');
    drag = null;
  }

  /** Vị trí con trỏ → null (chưa ở nửa bên kia) hoặc { anchor }. */
  function spotAt(e) {
    const el = e.target.closest?.('.duo-scroll');
    if (!el || !drag.duo.contains(el)) return null;
    const box = el.getBoundingClientRect();
    // khe hẹp giữa hai thẻ vẫn tính là thẻ gần nhất
    const card = [0, 5, -5].map((dy) => document.elementFromPoint(e.clientX, e.clientY + dy)?.closest('.duo-card')).find(Boolean);
    const side = card ? card.dataset.side : box.width > WIDE ? (e.clientX < box.left + box.width / 2 ? 'a' : 'b') : null;
    if (side !== drag.to) return null;
    if (!card) return { anchor: null };
    const r = card.getBoundingClientRect();
    return { anchor: { id: card.dataset.id, after: e.clientY > r.top + r.height / 2 } };
  }

  function show(spot) {
    const key = spot ? JSON.stringify(spot.anchor) : 'none';
    if (key === drag.key) return;
    drag.key = key;
    clearMarks();
    if (!spot) {
      drag.tip.textContent = `Kéo sang nửa ${drag.to === 'a' ? 'trái' : 'phải'} để chép`;
      return;
    }
    const info = describe(drag.from, drag.ids, spot.anchor);
    drag.tip.textContent = info.text;
    info.replace.forEach((id) => cardOf(drag.to, id)?.classList.add('is-target'));
    if (info.insert && spot.anchor) cardOf(drag.to, spot.anchor.id)?.classList.add(spot.anchor.after ? 'drop-after' : 'drop-before');
  }

  root.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.duo-card[draggable="true"]');
    if (!card) return;
    const from = card.dataset.side;
    const ids = pick(from, card.dataset.id);
    const duo = card.closest('.duo');
    const tip = document.createElement('div');
    tip.className = 'duo-tip';
    tip.setAttribute('role', 'status');
    drag = { from, to: from === 'a' ? 'b' : 'a', ids, duo, tip, key: '' };
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', card.querySelector('.duo-name').textContent);
    if (ids.length > 1) {
      const ghost = document.createElement('div');
      ghost.className = 'duo-ghost';
      ghost.textContent = `${ids.length} prompt`;
      document.body.append(ghost);
      e.dataTransfer.setDragImage(ghost, 14, 14);
      setTimeout(() => ghost.remove());
    }
    // đổi giao diện ngay trong dragstart làm vài trình duyệt hủy thao tác kéo
    setTimeout(() => {
      if (!drag) return;
      duo.dataset.drag = drag.to;
      document.body.classList.add('is-dragging-prompt'); // thông báo góc màn hình không được che chỗ thả
      duo.append(tip);
      if (!drag.key) show(null);
    });
  });
  root.addEventListener('dragover', (e) => {
    if (!drag) return;
    const spot = spotAt(e);
    show(spot);
    if (!spot) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const spot = spotAt(e);
    const { from, ids } = drag;
    finish();
    if (spot) drop(from, ids, spot.anchor);
  });
  document.addEventListener('dragend', finish);
}
