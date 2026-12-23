/** Cây DOM tối giản cho test: đủ cho page-text.js, không thay trình phân tích HTML của trình duyệt. */
const VOID = new Set(['br', 'img', 'meta', 'link', 'hr', 'input']);
const ENTITY = { nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"' };

export function parseHtml(html) {
  const make = (nodeName, attrs = {}) => ({ nodeType: 1, nodeName: nodeName.toUpperCase(), childNodes: [], parentNode: null, getAttribute: (a) => (a in attrs ? attrs[a] : null) });
  const root = make('html');
  let at = root;
  const add = (n) => {
    n.parentNode = at;
    at.childNodes.push(n);
  };
  for (const [tok, close, tag, rest, text] of html.matchAll(/<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-z][\w-]*)([^>]*)>|([^<]+)/gi)) {
    if (text !== undefined) add({ nodeType: 3, nodeName: '#text', childNodes: [], nodeValue: text.replace(/&(\w+);/g, (m, e) => ENTITY[e] ?? m) });
    else if (!tag || /^html$/i.test(tag) || tok.startsWith('<!')) continue;
    else if (close) {
      let n = at;
      while (n && n.nodeName !== tag.toUpperCase()) n = n.parentNode;
      if (n?.parentNode) at = n.parentNode;
    } else {
      const el = make(tag, Object.fromEntries([...rest.matchAll(/([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? ''])));
      add(el);
      if (!VOID.has(tag.toLowerCase())) at = el;
    }
  }
  return root;
}
