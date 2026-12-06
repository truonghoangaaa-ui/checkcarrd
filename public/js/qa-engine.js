/**
 * SillyTavern Technical QA Audit Engine (Categories 0..7)
 * Based on st-qa-and-debugging, st-mvu-zod, st-ejs, st-worldbook, st-regex, st-ui-ux
 */

import {
  initializeVariablesFromCard,
  buildFourWayReconciliation,
  inspectEjsDecorators,
} from './variable-engine.js';
import { estimateTokens } from './utils.js';

const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

export function runFullQaAudit(cardState, liveStatData) {
  const issues = [];
  const data = cardState?.data || {};
  const book = data.character_book || { entries: [] };
  const entries = book.entries || [];
  const regexScripts = data.extensions?.regex_scripts || [];
  const thScripts = data.extensions?.tavern_helper?.scripts || [];

  const push = (category, severity, title, detail, target = null) => {
    issues.push({ category, severity, title, detail, target });
  };

  // QA 0: Spec Integrity & Worldbook Link
  if (cardState.spec !== 'chara_card_v3') {
    push('QA 0 · Cấu trúc Card', 'MINOR', 'Card chưa ở chuẩn chara_card_v3', `spec hiện tại là "${cardState.spec || 'trống'}". Khi xuất từ studio sẽ chuẩn hóa lên chara_card_v3 (3.0).`, { type: 'meta' });
  }
  if (book.name && data.extensions?.world !== book.name) {
    push(
      'QA 0 · Cấu trúc Card',
      'MAJOR',
      'Lệch liên kết data.extensions.world vs character_book.name',
      `extensions.world = "${data.extensions?.world || '(trống)'}" nhưng character_book.name = "${book.name}". SillyTavern có thể không tự gắn Worldbook khi import!`,
      { type: 'meta' }
    );
  }
  const hasDisableLeak = entries.some((e) => e._rawHadDisableFlag);
  if (hasDisableLeak && cardState.sourceType !== 'worldbook') {
    push(
      'QA 0 · Cấu trúc Card',
      'MINOR',
      'Phát hiện trường "disable" kiểu Standalone trong character_book',
      'Trong CCv3 chuẩn dùng `enabled: boolean`. Studio đã tự chuẩn hóa và sẽ xuất sạch khi Export.',
      { type: 'worldbook' }
    );
  }

  // QA 1: Residual CJK Scan
  const checkCjk = (label, text, target) => {
    if (!text) return;
    const m = String(text).match(CJK_RE);
    if (m) {
      const idx = m.index;
      const snippet = String(text).slice(Math.max(0, idx - 12), idx + 20).replace(/\n/g, ' ');
      push('QA 1 · Dịch thuật & CJK', 'MAJOR', `Sót ký tự CJK trong ${label}`, `Đoạn trích: "...${snippet}..."`, target);
    }
  };
  checkCjk('description', data.description, { type: 'meta' });
  checkCjk('first_mes', data.first_mes, { type: 'meta' });
  for (const e of entries) {
    checkCjk(`Entry "${e.comment}"`, `${e.comment}\n${e.content}`, { type: 'entry', id: e.id });
  }

  // QA 2: 4-Way MVU Key & Enum Reconciliation
  const initRes = initializeVariablesFromCard(cardState);
  for (const w of initRes.warnings) {
    if (w.type === 'INITVAR_ENABLED') {
      push('QA 6 · YAML [initvar]', 'CRITICAL', 'Entry [initvar] đang BẬT (enabled: true)', w.message, { type: 'entry', id: initRes.entryId });
    } else if (w.type === 'YAML_COLON_TRAP') {
      push('QA 6 · YAML [initvar]', 'CRITICAL', 'YAML Colon Trap trong [initvar]', w.message, { type: 'entry', id: initRes.entryId });
    }
  }
  for (const err of initRes.errors) {
    push('QA 6 · YAML [initvar]', 'CRITICAL', 'Lỗi parse YAML [initvar]', err.message, { type: 'entry', id: initRes.entryId });
  }

  const recon = buildFourWayReconciliation(cardState, liveStatData || initRes.statData);
  for (const row of recon.rows) {
    if (row.status === 'MISSING_INITVAR') {
      push('QA 2 · Đồng bộ 4 chiều MVU', 'MAJOR', `Biến "${row.path}" thiếu trong [initvar]`, row.note, { type: 'variables' });
    } else if (row.status === 'ENUM_MISMATCH') {
      push('QA 2 · Đồng bộ 4 chiều MVU', 'CRITICAL', `Lệch enum tại "${row.path}"`, row.note, { type: 'variables' });
    } else if (row.status === 'MISSING_SCHEMA') {
      push('QA 2 · Đồng bộ 4 chiều MVU', 'MINOR', `Biến "${row.path}" chưa có trong Schema Zod`, row.note, { type: 'variables' });
    }
  }
  for (const bad of recon.mvuRules.badStatDataPrefix) {
    push(
      'QA 2 · Đồng bộ 4 chiều MVU',
      'CRITICAL',
      `Sai tiền tố /stat_data trong "${bad.comment}"`,
      `Đường dẫn "${bad.path}" viết thừa "/stat_data/". Gốc "/" của JSONPatch đã nằm trong stat_data.`,
      { type: 'entry', id: bad.entryId }
    );
  }

  // QA 3 & QA 4: getwi exact match, EJS syntax & decorators
  const entryByComment = new Map(entries.map((e) => [e.comment || '', e]));
  const pulledByGetwi = new Set();

  for (const e of entries) {
    const content = e.content || '';
    const isEjs = /<%|@@(?:preprocessing|generate_before|always_enabled|initial_variables)/i.test(content);

    if (isEjs) {
      const decIssues = inspectEjsDecorators(content);
      for (const di of decIssues) {
        push('QA 4 · EJS & Decorator', di.severity, `Lỗi EJS tại "${e.comment}"`, di.message, { type: 'entry', id: e.id });
      }

      // Check translated JS variable names with spaces inside <% ... %>
      const jsBlocks = [...content.matchAll(/<%[_=#-]?([\s\S]*?)[_-]?%>/g)];
      for (const blk of jsBlocks) {
        const code = blk[1];
        const badVar = code.match(/\b(?:let|const|var)\s+([\p{L}_$][\p{L}\p{N}_$]*\s+[\p{L}_$]+)\s*=/u);
        if (badVar) {
          push(
            'QA 4 · EJS & Decorator',
            'CRITICAL',
            `Tên biến JS có dấu cách trong "${e.comment}"`,
            `Phát hiện khai báo "${badVar[0]}" (thường do dịch tự động đè vào code JS). Sẽ gây SyntaxError!`,
            { type: 'entry', id: e.id }
          );
        }
      }
    }

    // Check getwi() targets
    const getwiRe = /getwi\s*\(([^)]+)\)/g;
    let m;
    while ((m = getwiRe.exec(content)) !== null) {
      const args = [...m[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
      if (!args.length) continue;
      const targetTitle = args[args.length - 1];
      pulledByGetwi.add(targetTitle);

      const exact = entryByComment.get(targetTitle);
      if (!exact) {
        const ciMatch = entries.find((x) => (x.comment || '').toLowerCase() === targetTitle.toLowerCase());
        push(
          'QA 3 · getwi & Scope API',
          'CRITICAL',
          `getwi("${targetTitle}") không khớp entry đích`,
          ciMatch
            ? `Entry "${e.comment}" gọi "${targetTitle}" nhưng tên thật là "${ciMatch.comment}" (phân biệt hoa-thường!).`
            : `Entry "${e.comment}" gọi "${targetTitle}" nhưng không tìm thấy entry nào cùng tên trong Worldbook.`,
          { type: 'entry', id: e.id }
        );
      } else if (exact.enabled) {
        push(
          'QA 3 · getwi & Scope API',
          'MAJOR',
          `Target getwi "${exact.comment}" đang bật (enabled: true)`,
          `Entry được gọi bằng getwi() từ "${e.comment}" nên đặt enabled: false để tránh kích hoạt kép.`,
          { type: 'entry', id: exact.id }
        );
      }
    }
  }

  // QA 5: Zod & TavernHelper scripts checks
  for (const si of recon.schemaInfo.issues) {
    push('QA 5 · Zod & TavernHelper', si.severity, 'Lỗi Schema Zod / JS', si.message, { type: 'scripts', id: si.scriptId });
  }
  for (const script of thScripts) {
    if (/\bgetAllVariables\s*\(/.test(script.content || '')) {
      push(
        'QA 3 · getwi & Scope API',
        'MINOR',
        `Script "${script.name}" dùng getAllVariables()`,
        'Khuyến nghị đổi sang getVariables({ type: "chat" | "message" }) hoặc Mvu.getMvuData() để tránh trộn scope.',
        { type: 'scripts', id: script.id }
      );
    }
  }

  // QA 7: [STAGE] continuity, Orphan disabled entries, Regex DOMPurify & \b
  let constantTokens = 0;
  for (const e of entries) {
    if (e.enabled && e.constant) {
      constantTokens += estimateTokens(e.content);
    }

    // Check [STAGE N] continuity
    const stages = [...(e.content || '').matchAll(/\[STAGE\s+(\d+)\]/gi)].map((m) => Number(m[1]));
    if (stages.length > 1) {
      const sorted = [...new Set(stages)].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] - sorted[i - 1] > 1) {
          push(
            'QA 7 · Stage, Orphan & Regex',
            'MAJOR',
            `Nhảy cóc [STAGE] trong "${e.comment}"`,
            `Tìm thấy các mốc [${sorted.join(', ')}] — bị thiếu STAGE giữa ${sorted[i - 1]} và ${sorted[i]}.`,
            { type: 'entry', id: e.id }
          );
        }
      }
    }

    // Orphan disabled entry check
    const cLower = (e.comment || '').toLowerCase();
    const isInit = cLower.includes('[initvar]') || cLower === 'initvar';
    if (!e.enabled && !isInit && !pulledByGetwi.has(e.comment || '')) {
      push(
        'QA 7 · Stage, Orphan & Regex',
        'MINOR',
        `Entry tắt mồ côi: "${e.comment}"`,
        'Entry đặt enabled: false nhưng không có lệnh getwi() nào gọi tới (kiểm tra nếu cố ý giữ lại để mở rộng).',
        { type: 'entry', id: e.id }
      );
    }
  }

  const budget = book.token_budget || 2048;
  if (constantTokens > budget * 0.6) {
    push(
      'QA 7 · Stage, Orphan & Regex',
      'MINOR',
      `Nhóm Constant chiếm ${constantTokens} tokens (${Math.round((constantTokens / budget) * 100)}% budget)`,
      'Nên giữ nhóm constant dưới 30–40% token_budget để chừa không gian cho lịch sử chat và entry theo từ khóa.',
      { type: 'worldbook' }
    );
  }

  // Regex checks
  for (const r of regexScripts) {
    if (r.disabled) continue;
    const rep = String(r.replaceString || '');
    if (r.markdownOnly && /<script[\s>]/i.test(rep) && !/```html/i.test(rep)) {
      push(
        'QA 7 · Stage, Orphan & Regex',
        'CRITICAL',
        `Regex "${r.scriptName}" xuất <script> ngoài block \`\`\`html`,
        'DOMPurify của SillyTavern sẽ cắt bỏ <script> khiến nút bấm/UI chết đứng. Hãy bọc trong fenced ```html ... ```!',
        { type: 'regex', id: r.id }
      );
    }
    if (r.markdownOnly && r.promptOnly && rep.length > 300 && /<[a-z]+/i.test(rep)) {
      push(
        'QA 7 · Stage, Orphan & Regex',
        'CRITICAL',
        `Regex "${r.scriptName}" bật cả markdownOnly lẫn promptOnly với HTML lớn`,
        'HTML hiển thị sẽ bị bơm ngược vào prompt gửi LLM mỗi lượt! Hãy tách riêng promptOnly và markdownOnly.',
        { type: 'regex', id: r.id }
      );
    }
  }

  const counts = {
    CRITICAL: issues.filter((i) => i.severity === 'CRITICAL').length,
    MAJOR: issues.filter((i) => i.severity === 'MAJOR').length,
    MINOR: issues.filter((i) => i.severity === 'MINOR').length,
  };

  return {
    issues,
    counts,
    passed: counts.CRITICAL === 0 && counts.MAJOR === 0,
  };
}
