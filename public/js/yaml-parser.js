/**
 * Đọc YAML [initvar] bằng CHÍNH thư viện `yaml` (eemeli/yaml v2) mà MVU / Tavern Helper dùng,
 * nên hiểu đủ cú pháp: flow mapping `{ a: 1 }`, flow sequence `[a, b]`, anchor, block scalar…
 * Kèm các cảnh báo riêng cho SillyTavern:
 *  - YAML Colon Trap: giá trị chưa bọc nháy chứa ": " (MVU parse lỗi cả khối)
 *  - thụt lề bằng Tab
 */
import { parseDocument } from '../vendor/yaml.js';

/**
 * Extract YAML text if wrapped in <initvar>...</initvar> or ```yaml ... ```
 */
export function extractInitvarYaml(rawContent) {
  if (!rawContent) return '';
  let text = String(rawContent).trim();
  const tagMatch = text.match(/<initvar>([\s\S]*?)<\/initvar>/i);
  if (tagMatch) text = tagMatch[1].trim();
  const fenceMatch = text.match(/```(?:ya?ml|json)?\s*\n([\s\S]*?)```/i);
  if (fenceMatch) text = fenceMatch[1].trim();
  return text;
}

const COLON_TRAP_CODES = new Set(['BLOCK_AS_IMPLICIT_KEY']);

export function parseInitvarYaml(rawContent) {
  const yamlText = extractInitvarYaml(rawContent);
  const warnings = [];
  const errors = [];

  if (!yamlText) {
    return { data: {}, warnings, errors, rawYaml: '' };
  }

  // JSON thuần (MVU cũng nhận)
  if (/^[{[]/.test(yamlText)) {
    try {
      const parsed = JSON.parse(yamlText);
      return { data: parsed, warnings, errors, rawYaml: yamlText };
    } catch {
      /* không phải JSON chuẩn — thử YAML (flow mapping cũng là YAML hợp lệ) */
    }
  }

  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  lines.forEach((l, i) => {
    if (/^\t+/.test(l)) {
      warnings.push({
        type: 'YAML_TAB_INDENT',
        severity: 'MAJOR',
        line: i + 1,
        message: `Dòng ${i + 1}: Dùng ký tự Tab để thụt lề trong YAML (nên dùng 2 dấu cách).`,
      });
    }
  });
  // Tab thụt lề làm YAML lỗi hẳn → đổi tạm thành dấu cách để vẫn đọc được dữ liệu (đã cảnh báo ở trên)
  const text = lines.map((l) => l.replace(/^\t+/, (m) => '  '.repeat(m.length))).join('\n');

  const doc = parseDocument(text, { uniqueKeys: true, prettyErrors: false, strict: false });
  for (const e of doc.errors) {
    const line = e.linePos?.[0]?.line ?? null;
    const src = line ? lines[line - 1]?.trim() || '' : '';
    const first = String(e.message || '').split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
    if (COLON_TRAP_CODES.has(e.code) || /Nested mappings are not allowed in compact mappings/.test(first)) {
      warnings.push({
        type: 'YAML_COLON_TRAP',
        severity: 'CRITICAL',
        line,
        message: `Dòng ${line}: Phát hiện bẫy YAML Colon Trap (giá trị chứa ": " chưa bọc ngoặc kép) -> "${src.slice(0, 60)}"`,
      });
    } else if (e.code === 'DUPLICATE_KEY') {
      errors.push({ line, message: `Dòng ${line}: Trùng khóa trong cùng một cấp -> "${src.slice(0, 60)}" (MVU sẽ báo lỗi khi parse).` });
    } else {
      errors.push({ line, message: `Dòng ${line ?? '?'}: ${first}${src ? ` -> "${src.slice(0, 60)}"` : ''}` });
    }
  }

  let data = {};
  try {
    const js = doc.toJS({ maxAliasCount: 1000 });
    if (js && typeof js === 'object' && !Array.isArray(js)) data = js;
    else if (js !== null && js !== undefined) errors.push({ line: 1, message: 'Gốc của [initvar] phải là object (danh sách khóa: giá trị).' });
  } catch (e) {
    errors.push({ line: null, message: `Không đọc được YAML: ${String(e.message || e).split('\n')[0]}` });
  }
  return { data, warnings, errors, rawYaml: yamlText };
}
