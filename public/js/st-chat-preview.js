/**
 * Preview "như SillyTavern + Tavern Helper": một trang ST giả trong iframe cách ly
 * (#chat > .mes[mesid] > .mes_text), tin nhắn hiển thị đúng quy trình ST
 * (regex → showdown → DOMPurify, class được thêm tiền tố "custom-", <style> viết lại theo .mes_text),
 * rồi chạy MỌI script Tavern Helper đang bật trên chính trang đó — vì trong ST, script TH thao tác
 * thẳng lên trang ST (window.parent.document, $ của trang ST).
 */
import { TH_API } from './th-api.js';
import { thCardData, thScriptEntries, isMvuFrameworkLoader, prepareThCode, escapeInlineScript, thShimMain, zodToSchemaJson } from './th-scripts.js';

/* ------------------------------------------------------------------ */
/* Chạy TRONG iframe (được nhúng bằng toString — không dùng biến ngoài) */
/* ------------------------------------------------------------------ */

export function stHostMain(cfg) {
  const realParent = window.__thRealParent;
  const shim = window.__thShim;
  const send = (type, payload) => {
    try {
      realParent.postMessage({ __thRun: cfg.channel, type, payload }, '*');
    } catch {
      /* bỏ qua */
    }
  };

  /* ---- định dạng tin nhắn như messageFormatting() của ST ---- */
  let converter = null;
  try {
    converter = new window.showdown.Converter({
      emoji: true,
      literalMidWordUnderscores: true,
      parseImgDimensions: true,
      tables: true,
      underline: true,
      simpleLineBreaks: true,
      strikethrough: true,
      disableForced4SpacesIndentedSublists: true,
    });
  } catch {
    converter = { makeHtml: (t) => t };
  }
  const purify = window.DOMPurify;
  if (purify && purify.addHook) {
    purify.addHook('afterSanitizeAttributes', (node) => {
      if ('target' in node) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener');
      }
    });
    purify.addHook('uponSanitizeAttribute', (_node, data, conf) => {
      if (!conf.MESSAGE_SANITIZE || data.attrName !== 'class' || !data.attrValue) return;
      data.attrValue = data.attrValue
        .split(' ')
        .map((v) => (!v || v.startsWith('fa-') || v.startsWith('note-') || v === 'monospace' || v.startsWith('custom-') ? v : `custom-${v}`))
        .join(' ');
    });
  }
  const splitSelectors = (sel) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of sel) {
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const prefixClasses = (sel) => sel.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (m, c) => (c.startsWith('custom-') ? m : `.custom-${c}`));
  const rewriteCss = (css) => {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      const walk = (rules) =>
        [...rules]
          .map((r) => {
            if (r.type === 1) return `${splitSelectors(r.selectorText).map((x) => `.mes_text ${prefixClasses(x)}`).join(', ')} {${r.style.cssText}}`;
            if (r.type === 4) return `@media ${r.conditionText || r.media.mediaText} {${walk(r.cssRules)}}`;
            if (r.type === 3) return '';
            return r.cssText;
          })
          .join('\n');
      return walk(sheet.cssRules);
    } catch {
      return '';
    }
  };
  const format = (text) => {
    let mes = String(text ?? '');
    mes = mes.replace(/\{\{char\}\}/gi, cfg.charName).replace(/\{\{user\}\}/gi, cfg.userName);
    mes = mes.replace(/<([^>]+)>/g, (_m, c) => `<${c.replace(/"/g, '\ufffe')}>`);
    mes = mes.replace(/<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim, (m, p1, p2, p3, p4, p5, p6) => {
      if (p1) return `<q>"${p1.slice(1, -1)}"</q>`;
      if (p2) return `<q>“${p2.slice(1, -1)}”</q>`;
      if (p3) return `<q>«${p3.slice(1, -1)}»</q>`;
      if (p4) return `<q>「${p4.slice(1, -1)}」</q>`;
      if (p5) return `<q>『${p5.slice(1, -1)}』</q>`;
      if (p6) return `<q>＂${p6.slice(1, -1)}＂</q>`;
      return m;
    });
    mes = mes.replace(/\ufffe/g, '"');
    mes = converter.makeHtml(mes).trim();
    const styles = [];
    mes = mes.replace(/<style>([\s\S]+?)<\/style>/gi, (_m, css) => {
      styles.push(css);
      return `<custom-style>${styles.length - 1}</custom-style>`;
    });
    if (purify && purify.sanitize) mes = purify.sanitize(mes, { MESSAGE_SANITIZE: true, ADD_TAGS: ['custom-style'] });
    return mes.replace(/<custom-style>(\d+)<\/custom-style>/g, (_m, i) => `<style>${rewriteCss(styles[Number(i)] || '')}</style>`);
  };

  /* ---- khối ```html → iframe (như TH), nội dung do app dựng (có cầu nối biến) ---- */
  let fenceSeq = 0;
  const pendingFence = new Map();
  const mountFences = (root) => {
    for (const code of root.querySelectorAll('pre > code')) {
      const html = code.textContent || '';
      if (!/<!doctype|<html|<body|<\/(?:div|style|script|section|table)>/i.test(html)) continue;
      const key = `f${++fenceSeq}`;
      const frame = document.createElement('iframe');
      frame.className = 'th-code-iframe';
      // cùng origin với trang ST giả (origin riêng, không phải của app) → dùng chung API TH như trong ST
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups');
      frame.style.cssText = 'width:100%;border:0;min-height:120px;display:block';
      code.parentElement.replaceWith(frame);
      pendingFence.set(key, frame);
      const mes = code.closest('.mes');
      send('fence', { key, html, mesid: mes ? Number(mes.getAttribute('mesid')) : null });
    }
  };

  /* ---- DOM #chat ---- */
  const chatEl = document.getElementById('chat');
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const mesEl = (i) => chatEl.querySelector(`.mes[mesid="${i}"]`);
  const buildMes = (i, displayHtml) => {
    const m = shim.chat[i];
    const div = document.createElement('div');
    div.className = `mes${i === shim.chat.length - 1 ? ' last_mes' : ''}`;
    div.setAttribute('mesid', String(i));
    div.setAttribute('ch_name', m.name);
    div.setAttribute('is_user', String(!!m.is_user));
    div.setAttribute('is_system', String(!!m.is_system));
    div.setAttribute('swipeid', String(m.swipe_id || 0));
    const swipes = !m.is_user && m.swipes.length > 1;
    div.innerHTML = `<div class="mesAvatarWrapper"><div class="avatar">${esc((m.name || '?').slice(0, 1))}</div></div><div class="mes_block"><div class="ch_name"><span class="name_text">${esc(m.name)}</span><small class="mesIDDisplay">#${i}</small>${swipes ? `<span class="swipes-counter">${m.swipe_id + 1}/${m.swipes.length}</span>` : ''}</div><div class="mes_text"></div></div>${swipes ? '<div class="swipe_left fa-solid fa-chevron-left" title="Trang trước">‹</div><div class="swipe_right fa-solid fa-chevron-right" title="Trang sau">›</div>' : ''}`;
    const text = div.querySelector('.mes_text');
    text.innerHTML = displayHtml;
    mountFences(text);
    return div;
  };
  const renderedEvent = (i) => {
    const ev = window.tavern_events || {};
    const m = shim.chat[i];
    if (!m) return undefined;
    return window.eventEmit(m.is_user ? ev.USER_MESSAGE_RENDERED : ev.CHARACTER_MESSAGE_RENDERED, i);
  };
  /** Tin cuối đổi → ST chuyển class last_mes (script hay bám vào class này). */
  const markLast = () => {
    const last = shim.chat.length - 1;
    for (const el of chatEl.querySelectorAll('.mes')) el.classList.toggle('last_mes', Number(el.getAttribute('mesid')) === last);
  };
  const scrollToLast = () => {
    const el = mesEl(shim.chat.length - 1);
    if (el && shim.chat.length > 1) chatEl.scrollTop = el.offsetTop - chatEl.offsetTop;
  };

  // app chạy regex (nằm ngoài iframe) rồi trả text hiển thị
  let reqSeq = 0;
  const pendingRegex = new Map();
  const regexed = (i) =>
    new Promise((resolve) => {
      const m = shim.chat[i];
      const id = ++reqSeq;
      pendingRegex.set(id, resolve);
      send('regex', { req: id, index: i, text: m.mes, is_user: m.is_user, depth: shim.chat.length - 1 - i });
      setTimeout(() => pendingRegex.has(id) && (pendingRegex.delete(id), resolve(m.mes)), 3000);
    });

  const rerender = async (ids) => {
    // tin nhắn thêm/bớt giữa chat → số thứ tự lệch, vẽ lại cả khung như ST
    const all = !ids || [...chatEl.querySelectorAll('.mes')].some((el) => Number(el.getAttribute('mesid')) >= shim.chat.length);
    const list = all ? shim.chat.map((_m, i) => i) : ids.filter((i) => shim.chat[i]);
    const texts = await Promise.all(list.map(regexed));
    let added = false;
    if (all) chatEl.innerHTML = '';
    list.forEach((i, k) => {
      const el = buildMes(i, format(texts[k]));
      const old = mesEl(i);
      if (old && !all) old.replaceWith(el);
      else {
        chatEl.appendChild(el);
        added = true;
      }
    });
    markLast();
    if (added && !all) scrollToLast();
    for (const i of list) await renderedEvent(i);
  };

  /* ---- nút script (thanh công cụ của TH); script đổi nút lúc chạy thì vẽ lại ---- */
  const btnBox = document.getElementById('th-buttons');
  const btnMap = new Map(Object.entries(cfg.scriptButtons || {}));
  const drawButtons = () => {
    const names = [...new Set([...btnMap.values()].flat().filter((b) => b && b.name && b.visible !== false).map((b) => b.name))];
    btnBox.innerHTML = names.map((n) => `<button class="menu_button" data-btn="${esc(n)}">${esc(n)}</button>`).join('');
  };
  const setButtons = (id, list) => {
    btnMap.set(String(id), list || []);
    drawButtons();
  };
  const press = (name) => {
    const bound = window.__thCore.boundButtons();
    if (!bound.includes(name)) send('unbound', { name, waiting: bound.filter((n) => !btnBox.querySelector(`[data-btn="${CSS.escape(n)}"]`)) });
    return window.eventEmit(`__btn_${name}`);
  };
  btnBox.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-btn]');
    if (b) press(b.dataset.btn);
  });

  window.__stHost = { format, rerender, setButtons };

  // lần đầu: text đã qua regex do app gửi sẵn → dựng ngay, trước khi script chạy
  (cfg.display || []).forEach((t, i) => chatEl.appendChild(buildMes(i, format(t))));
  drawButtons();
  scrollToLast();

  // vuốt đổi trang (swipe) tin nhắn
  chatEl.addEventListener('click', async (e) => {
    const t = e.target;
    const dir = t && t.closest && (t.closest('.swipe_left') ? -1 : t.closest('.swipe_right') ? 1 : 0);
    if (!dir) return;
    const i = Number(t.closest('.mes').getAttribute('mesid'));
    const m = shim.chat[i];
    const next = m.swipe_id + dir;
    if (next < 0 || next >= m.swipes.length) return;
    m.swipe_id = next;
    m.mes = m.swipes[next];
    window.__thCore.notifyVars();
    await rerender([i]);
    window.eventEmit((window.tavern_events || {}).MESSAGE_SWIPED, i);
  });

  // ô nhập và nút gửi của ST: gửi tin → AI giả trả lời
  const box = document.getElementById('send_textarea');
  const sendBox = async () => {
    const text = box.value;
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    if (/^\s*\//.test(text)) {
      await window.triggerSlash(text.trim());
      return;
    }
    if (text.trim()) await window.__thCore.sendUser(text);
    await window.__thCore.reply();
  };
  document.getElementById('send_but').addEventListener('click', sendBox);
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    document.getElementById('send_but').click();
  });

  /* ---- đo xem màn hình có vẽ ra gì không (cho "Thử hết màn hình") ---- */
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 3 || r.height < 3) return false;
    const st = el.ownerDocument.defaultView.getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.02;
  };
  const measure = (root) => ({
    text: (root.innerText || '').replace(/\s+/g, ' ').trim(),
    media: [...root.querySelectorAll('img,canvas,video,svg')].filter(seen).length,
    controls: [...root.querySelectorAll('button,input,select,textarea,[role="button"],a[href]')].filter(seen).length,
  });
  const probe = () => {
    const mes = mesEl(shim.chat.length - 1) || chatEl;
    const frames = [...mes.querySelectorAll('iframe')].map((f) => {
      try {
        return { ...measure(f.contentDocument.body), h: f.offsetHeight };
      } catch {
        return { text: '', media: 0, controls: 0, h: f.offsetHeight, closed: true };
      }
    });
    // giao diện do script gắn thẳng vào trang ST (cửa sổ nổi, thanh dưới cùng…)
    const outside = [...document.body.children].filter((el) => el.id !== 'sheld' && !/^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(el.tagName) && !el.classList.contains('th-script-frame'));
    const overlays = outside.flatMap((el) => [el, ...el.querySelectorAll('*')]).filter(seen);
    const text = mes.querySelector('.mes_text') || mes;
    const all = outside.map((el) => el.innerText || '').join(' ') + (document.getElementById('sheld').innerText || '');
    let sig = overlays.length * 31 + document.body.querySelectorAll('*').length;
    for (let i = 0; i < all.length; i++) sig = (sig * 33 + all.charCodeAt(i)) >>> 0;
    return { mes: { ...measure(text), html: text.innerHTML.length }, frames, overlays: overlays.length, sig };
  };

  /** Bấm nút báo chiến đấu (hoặc thẻ "Chiến đấu") của thanh trạng thái, trong trang lẫn trong khối html. */
  const FIGHTING = /đang\s*(?:giao\s*chiến|chiến\s*đấu|giao\s*phong)|in\s*(?:combat|battle)|战斗中|交战中/i;
  const FIGHT_TAB = /^[^\p{L}]*(?:chiến\s*đấu|giao\s*chiến|giao\s*phong|chiến\s*cục|combat|battle|战斗)[^\p{L}]*$/iu;
  const findBattleButton = () => {
    const docs = [document];
    for (const f of document.querySelectorAll('iframe.th-code-iframe')) {
      try {
        if (f.contentDocument) docs.push(f.contentDocument);
      } catch {
        /* khung khác origin */
      }
    }
    const labelOf = (el) => (el.innerText || el.textContent || el.title || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const usable = docs.flatMap((d) => [...d.querySelectorAll('button,a,[role="button"],[role="tab"],[data-tab],span,div,i')]).filter((el) => {
      if (el.closest('#th-buttons, #send_form textarea, .mes_block > .ch_name')) return false;
      const t = labelOf(el);
      if (!t || t.length > 60 || !(FIGHTING.test(t) || FIGHT_TAB.test(t))) return false;
      return /^(?:BUTTON|A)$/.test(el.tagName) || el.getAttribute('role') || el.dataset.tab || el.ownerDocument.defaultView.getComputedStyle(el).cursor === 'pointer';
    });
    const el = usable.find((x) => FIGHTING.test(labelOf(x))) || usable.find((x) => FIGHT_TAB.test(labelOf(x)));
    return el && { el, label: labelOf(el) };
  };
  const openBattle = (tries = 6) => {
    const hit = findBattleButton();
    if (hit) {
      hit.el.click();
      send('opened', { label: hit.label });
    } else if (tries > 1) setTimeout(() => openBattle(tries - 1), 350);
  };

  // tin từ app (regex xong, iframe khối html) và từ iframe con (cầu nối biến)
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source === realParent) {
      if (!d || d.__thHost !== cfg.channel) return;
      if (d.type === 'setVars') {
        if (window.__thCore) window.__thCore.setStat(d.stat_data);
      } else if (d.type === 'press') {
        Promise.resolve(press(d.name)).catch((err) => send('error', { name: 'Error', message: String(err && err.message) }));
      } else if (d.type === 'openBattle') {
        openBattle();
      } else if (d.type === 'probe') {
        let data;
        try {
          data = probe();
        } catch (err) {
          data = { error: String(err) };
        }
        send('probe', { req: d.req, data });
      } else if (d.type === 'scripts') {
        startScripts(Array.isArray(d.scripts) ? d.scripts : []);
      } else if (d.type === 'regexed' && pendingRegex.has(d.req)) {
        pendingRegex.get(d.req)(d.text);
        pendingRegex.delete(d.req);
      } else if (d.type === 'inspect') {
        // chẩn đoán: app hỏi DOM hiện tại của trang ST giả
        let out;
        try {
          out = { title: document.title, body: document.body.innerHTML.length, query: d.selector ? [...document.querySelectorAll(d.selector)].slice(0, 20).map((el) => el.outerHTML.slice(0, d.max || 600)) : [], frames: [...document.querySelectorAll('iframe')].map((f) => ({ cls: f.className, src: (f.getAttribute('src') || '').slice(0, 120), srcdoc: (f.srcdoc || '').length, h: f.offsetHeight })) };
        } catch (err) {
          out = { error: String(err) };
        }
        send('inspect', out);
      } else if (d.type === 'fenceDoc' && pendingFence.has(d.key)) {
        pendingFence.get(d.key).srcdoc = d.srcdoc;
        pendingFence.delete(d.key);
      }
      return;
    }
    if (d && d.__stStudioBridge && e.source !== window) {
      if (d.type === 'resize' && d.payload && d.payload.height) {
        for (const f of document.querySelectorAll('iframe.th-code-iframe')) if (f.contentWindow === e.source) f.style.height = `${d.payload.height}px`;
      }
      try {
        realParent.postMessage(d, '*');
      } catch {
        /* bỏ qua */
      }
    }
  });

  /* ---- mỗi script một iframe con ẩn (như TH), window.parent = trang ST giả này ---- */
  const core = window.__thCore;
  const PRE_A = '<!DOCTYPE html><html><head><meta charset="utf-8"><script>parent.__thCore.bindScript(window, ';
  const PRE_B = ');</' + 'script></head><body>\n<script type="module">\n';
  const OFFSET = 2; // số dòng trước code của script trong srcdoc con
  let started = false;
  /* CSS lớn vừa gắn vào trang rồi bị gỡ hẳn: thường do hai script cùng dọn một chỗ, giao diện dùng nó sẽ trơ khung */
  const removedCss = [];
  const cssMark = (el) => el.id || [...el.attributes].map((a) => a.name).find((n) => n.startsWith('data-')) || '';
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.removedNodes) if (n.tagName === 'STYLE' && n.textContent.length > 4000) removedCss.push(n);
  }).observe(document.head, { childList: true });
  const reportLostCss = () => {
    const now = [...document.querySelectorAll('style')];
    const told = new Set();
    for (const el of removedCss) {
      const mark = cssMark(el);
      if (!mark || told.has(mark) || el.isConnected || now.some((x) => cssMark(x) === mark || x.textContent === el.textContent)) continue;
      told.add(mark);
      send('lostcss', { mark, size: el.textContent.length });
    }
  };
  const finish = () => {
    setTimeout(async () => {
      // schema vừa điền giá trị mặc định vào biến → khối html đã vẽ trước đó phải đọc lại
      if (shim.schemaChanged) {
        const ids = [...chatEl.querySelectorAll('.mes')].filter((el) => el.querySelector('iframe.th-code-iframe')).map((el) => Number(el.getAttribute('mesid')));
        if (ids.length) await rerender(ids);
      }
      for (let i = 0; i < shim.chat.length; i++) await renderedEvent(i);
      scrollToLast();
      reportLostCss();
      send('ready', { messages: shim.chat.length, scripts: cfg.scriptCount || 0 });
    }, 80);
  };
  const startScripts = (list) => {
    if (started) return;
    started = true;
    let pending = list.length;
    if (!pending) return finish();
    for (const sc of list) {
      const meta = { id: sc.id, name: sc.name, info: sc.info || '', buttons: sc.buttons || [], offset: OFFSET };
      const frame = document.createElement('iframe');
      frame.className = 'th-script-frame';
      frame.name = `TH-script--${sc.name}--${sc.id}`;
      frame.style.display = 'none';
      frame.srcdoc = `${PRE_A}${JSON.stringify(meta).replace(/</g, '\\u003c')}${PRE_B}${sc.code}\n</` + 'script></body></html>';
      frame.addEventListener('load', () => --pending === 0 && finish(), { once: true });
      document.body.appendChild(frame);
    }
  };
  window.__stHost.startScripts = startScripts;
  if (!core) send('error', { name: 'Error', message: 'Không khởi tạo được lõi Tavern Helper giả lập' });
  send('scripts', null); // xin app danh sách script
}

/* ------------------------------------------------------------------ */
/* Dựng srcdoc (chạy ở app)                                            */
/* ------------------------------------------------------------------ */

const ST_CSS = `
:root{--SmartThemeBodyColor:rgb(220,220,210);--SmartThemeEmColor:rgb(145,145,145);--SmartThemeUnderlineColor:rgb(188,231,207);--SmartThemeQuoteColor:rgb(225,138,36);--SmartThemeBlurTintColor:rgba(23,23,23,1);--SmartThemeChatTintColor:rgba(23,23,23,1);--SmartThemeUserMesBlurTintColor:rgba(0,0,0,.3);--SmartThemeBotMesBlurTintColor:rgba(60,60,60,.3);--SmartThemeShadowColor:rgba(0,0,0,.5);--SmartThemeBorderColor:rgba(0,0,0,.5);--mainFontSize:15px;--mainFontFamily:"Noto Sans",system-ui,sans-serif;--sheldWidth:50vw}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#0f0f11;color:var(--SmartThemeBodyColor);font-family:var(--mainFontFamily);font-size:var(--mainFontSize)}
body{display:flex;flex-direction:column}
#sheld{flex:1;min-height:0;display:flex;flex-direction:column;max-width:900px;width:100%;margin:0 auto}
#chat{flex:1;overflow-y:auto;padding:10px 10px 18px;background:var(--SmartThemeChatTintColor)}
.mes{display:flex;gap:10px;padding:12px 10px;border-bottom:1px solid rgba(255,255,255,.06);position:relative}
.mes[is_user="true"]{background:var(--SmartThemeUserMesBlurTintColor)}
.mesAvatarWrapper .avatar{width:42px;height:42px;border-radius:50%;background:#2b2b33;display:grid;place-items:center;font-weight:700;color:#d4a853}
.mes_block{flex:1;min-width:0}
.ch_name{display:flex;gap:8px;align-items:baseline;margin-bottom:4px}
.name_text{font-weight:700}
.mesIDDisplay,.swipes-counter{opacity:.5;font-size:.8em}
.mes_text{line-height:1.6;overflow-wrap:anywhere}
.mes_text p{margin:0 0 .8em}
.mes_text q,.mes_text q::before,.mes_text q::after{color:var(--SmartThemeQuoteColor)}
.mes_text q::before,.mes_text q::after{content:""}
.mes_text em,.mes_text i{color:var(--SmartThemeEmColor)}
.mes_text u{color:var(--SmartThemeUnderlineColor)}
.mes_text img{max-width:100%}
.mes_text pre{background:#1d1d22;padding:8px;border-radius:6px;overflow:auto}
.mes_text blockquote{border-left:3px solid #555;margin:0 0 .8em;padding-left:10px}
.swipe_left,.swipe_right{position:absolute;bottom:6px;cursor:pointer;font-size:22px;opacity:.6;user-select:none;padding:0 8px}
.swipe_left{right:44px}.swipe_right{right:10px}
.swipe_left:hover,.swipe_right:hover{opacity:1}
#form_sheld{border-top:1px solid rgba(255,255,255,.08);background:#17171b;padding:6px 10px 8px}
#th-buttons{display:flex;flex-wrap:wrap;gap:6px}
#th-buttons:not(:empty){margin-bottom:6px}
#send_form{display:flex;flex-direction:column}
#nonQRFormItems{display:flex;gap:6px;align-items:flex-end}
#leftSendForm,#rightSendForm{display:flex;align-items:center}
#send_textarea{flex:1;min-width:0;resize:none;min-height:36px;max-height:140px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:#222228;color:inherit;font:inherit}
#send_textarea:focus-visible{outline:2px solid var(--SmartThemeQuoteColor);outline-offset:-1px}
#send_but{min-width:44px;height:36px;display:grid;place-items:center;cursor:pointer;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:#2a2a31;color:inherit;font:inherit;font-size:13px;padding:0 12px}
#send_but:hover{background:#34343d}
#mes_stop{display:none}
.menu_button{background:#2a2a31;color:inherit;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 10px;cursor:pointer;font:inherit;font-size:13px}
.menu_button:hover{background:#34343d}
`;

/**
 * @param {object} o
 * @param {Array<{name?:string,is_user?:boolean,mes?:string,swipes?:string[],swipe_id?:number,stats?:object[]}>} o.messages
 * @param {string[]} o.display  text từng tin (swipe hiện tại) đã qua regex hiển thị
 * @param {Array} o.scripts     cây tavern_helper.scripts của card
 * @param {string} o.libsText   nội dung vendor/th-libs.js (đã escape)
 * @param {boolean} o.mvu       card dùng MVU → tin AI được cập nhật biến và chèn thanh trạng thái
 */
export function buildStChatSrcdoc({ channel, messages, display, scripts, statData, characterVars, charName, userName, libsText, cardData, mvu }) {
  const active = thScriptEntries(scripts || []).filter((e) => e.active && String(e.script.content || '').trim() && !isMvuFrameworkLoader(String(e.script.content)));
  const buttons = [];
  const scriptButtons = {};
  active.forEach((e, i) => {
    if (e.script.button?.enabled !== false) scriptButtons[String(e.script.id ?? `script-${i}`)] = e.script.button?.buttons || [];
  });
  for (const e of active) {
    if (e.script.button?.enabled === false) continue;
    for (const b of e.script.button?.buttons || []) if (b?.name && b.visible !== false && !buttons.includes(b.name)) buttons.push(b.name);
  }
  const cfg = {
    channel,
    shared: true,
    live: true,
    mvu: !!mvu,
    scriptButtons,
    api: { version: TH_API.version, globals: TH_API.globals, tavern_events: TH_API.tavern_events, iframe_events: TH_API.iframe_events },
    script: { id: 'st-preview', name: 'Preview', info: '', buttons: [] },
    statData: statData || {},
    characterVars: characterVars || {},
    card: thCardData(cardData || {}),
    charName: charName || 'Char',
    userName: userName || 'User',
    messages,
    display,
    scriptCount: active.length,
  };
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const head = [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<style>${ST_CSS}</style>`,
    `<script>${libsText || ''}</script>`,
    `<script>window.__thRealParent = window.parent;${escapeInlineScript(`(${thShimMain.toString()})(${json}, ${zodToSchemaJson.toString()});`)}</script>`,
    '</head><body>',
    '<div id="sheld"><div id="chat"></div>',
    `<div id="form_sheld"><div id="th-buttons">${buttons.map((b) => `<button class="menu_button" data-btn="${esc(b)}">${esc(b)}</button>`).join('')}</div><div id="send_form"><div id="nonQRFormItems"><div id="leftSendForm"></div><textarea id="send_textarea" rows="1" placeholder="Nhập tin nhắn, AI giả sẽ trả lời" aria-label="Tin nhắn"></textarea><div id="rightSendForm"><div id="mes_stop"></div><div id="send_but" class="interactable" role="button" tabindex="0" title="Gửi">Gửi</div></div></div></div></div></div>`,
    `<script>${escapeInlineScript(`(${stHostMain.toString()})(${json});`)}</script>`,
  ].join('\n');
  const html = `${head}\n</body></html>`;
  const list = active.map((e, i) => ({ id: String(e.script.id ?? `script-${i}`), name: e.script.name || '(không tên)', info: e.script.info || '', buttons: e.script.button?.buttons || [], code: prepareThCode(String(e.script.content)) }));
  return { html, scripts: list, scriptCount: active.length, buttons };
}

/**
 * Trang khởi động của iframe preview. Dùng URL data: để trang có origin riêng (không phải origin
 * của app) nhưng vẫn cùng origin với các iframe script con → script TH truy cập được
 * window.parent.document như trong ST mà không đụng được vào app. Nhận HTML từ app rồi ghi đè.
 */
export function stBootUrl(channel) {
  const html = `<!DOCTYPE html><meta charset="utf-8"><body style="background:#0f0f11;color:#888;font:13px sans-serif;padding:12px">Đang dựng trang SillyTavern giả…<script>addEventListener('message',function(e){var d=e.data;if(!d||d.__stBoot!==${JSON.stringify(channel)})return;document.open();document.write(d.html);document.close();});parent.postMessage({__stBootReady:${JSON.stringify(channel)}},'*');</script>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
