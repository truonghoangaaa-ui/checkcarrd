/** Mảnh giao diện dùng chung: icon, thông báo có nút hoàn tác, nhảy tới đúng chỗ trong ô nhập. */

export const icon = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/**
 * @param {string} msg
 * @param {'info'|'ok'|'err'} type
 * @param {{ label: string, run: () => void }} [action] nút trên thông báo (vd. Hoàn tác)
 */
export function toast(msg, type = 'info', action = null) {
  const wrap = document.querySelector('#toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = msg;
  el.appendChild(text);
  if (action) {
    // chỉ giữ nút hoàn tác của thao tác mới nhất, tránh hoàn tác sai thứ tự
    wrap.querySelectorAll('.toast.has-action').forEach((old) => old.remove());
    el.classList.add('has-action');
    const b = document.createElement('button');
    b.className = 'btn btn-xs btn-secondary';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      el.remove();
      action.run();
    });
    el.appendChild(b);
  }
  wrap.appendChild(el);
  while (wrap.children.length > 4) wrap.firstChild.remove();
  setTimeout(() => el.remove(), action ? 9000 : type === 'err' ? 6000 : 3400);
}

/** Bôi chọn [start, start+len) trong textarea và cuộn tới đó — cuộn cả ô nhập lẫn khung chứa nó. */
export function revealInTextarea(ta, start, len = 0) {
  const text = ta.value;
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.min(text.length, from + len);
  // dựng bản sao cùng cỡ chữ để đo chiều cao phần đứng trước (đúng cả khi dòng dài bị xuống hàng)
  const cs = getComputedStyle(ta);
  const probe = document.createElement('div');
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'borderRightWidth', 'boxSizing']) probe.style[p] = cs[p];
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', width: `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`, borderStyle: 'solid', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  probe.textContent = text.slice(0, from);
  const mark = document.createElement('span');
  mark.textContent = text.slice(from, to) || '​';
  probe.appendChild(mark);
  document.body.appendChild(probe);
  const y = mark.offsetTop;
  probe.remove();

  ta.focus({ preventScroll: true });
  ta.setSelectionRange(from, to);
  ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
  const scroller = scrollParent(ta);
  if (scroller) {
    const inside = y - ta.scrollTop;
    const top = ta.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top + inside - scroller.clientHeight / 3);
  }
}

function scrollParent(el) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return null;
}

/** Làm nổi một khối vừa được nhảy tới. */
export function flash(el) {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}
