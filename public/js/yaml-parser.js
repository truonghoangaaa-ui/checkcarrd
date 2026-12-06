/**
 * Zero-dependency YAML parser + SillyTavern [initvar] Colon Trap detector.
 * Supports nested objects, arrays, inline JSON-like arrays/objects,
 * booleans, numbers, null, single/double quotes, comments, and block scalars (| / >).
 */

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && raw[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function parseScalar(rawVal, lineNo, warnings) {
  const val = stripInlineComment(rawVal).trim();
  if (val === '' || val === 'null' || val === '~') return null;
  if (val === 'true' || val === 'True' || val === 'TRUE') return true;
  if (val === 'false' || val === 'False' || val === 'FALSE') return false;

  // Quoted strings
  if ((val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)) {
    if (val.startsWith('"')) {
      try {
        return JSON.parse(val);
      } catch {
        return val.slice(1, -1);
      }
    }
    return val.slice(1, -1).replace(/''/g, "'");
  }

  // Inline array or object
  if ((val.startsWith('[') && val.endsWith(']')) || (val.startsWith('{') && val.endsWith('}'))) {
    try {
      return JSON.parse(val);
    } catch {
      // Try lenient inline array: [a, b, c]
      if (val.startsWith('[') && val.endsWith(']')) {
        const inner = val.slice(1, -1).trim();
        if (!inner) return [];
        return inner.split(',').map((item) => parseScalar(item.trim(), lineNo, warnings));
      }
    }
  }

  // Number
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(val)) {
    return Number(val);
  }

  // Detect YAML Colon Trap (unquoted `: ` inside scalar value)
  if (/:\s+/.test(val)) {
    warnings.push({
      type: 'YAML_COLON_TRAP',
      severity: 'CRITICAL',
      line: lineNo,
      message: `Dòng ${lineNo}: Phát hiện bẫy YAML Colon Trap (chứa ": " chưa bọc ngoặc kép) -> "${val.slice(0, 60)}"`,
    });
  }

  return val;
}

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

export function parseInitvarYaml(rawContent) {
  const yamlText = extractInitvarYaml(rawContent);
  const warnings = [];
  const errors = [];

  if (!yamlText) {
    return { data: {}, warnings, errors, rawYaml: '' };
  }

  // If valid JSON directly
  if (yamlText.startsWith('{')) {
    try {
      const parsed = JSON.parse(yamlText);
      return { data: parsed, warnings, errors, rawYaml: yamlText };
    } catch (e) {
      errors.push({ line: 1, message: `JSON không hợp lệ trong [initvar]: ${e.message}` });
      return { data: {}, warnings, errors, rawYaml: yamlText };
    }
  }

  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const root = {};
  // Stack items: { indent, container, keyForPending }
  const stack = [{ indent: -1, container: root }];

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;

    // Tab indentation warning
    if (/^\t+/.test(rawLine)) {
      warnings.push({
        type: 'YAML_TAB_INDENT',
        severity: 'MAJOR',
        line: lineNo,
        message: `Dòng ${lineNo}: Dùng ký tự Tab để thụt lề trong YAML (nên dùng 2 dấu cách).`,
      });
    }

    const indent = rawLine.match(/^ */)[0].length;
    const trimmed = rawLine.trim();

    // Pop stack until parent indent < current indent
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];

    // Array item: `- value` or `- key: val`
    if (trimmed.startsWith('- ') || trimmed === '-') {
      let arr = parent.container;
      if (!Array.isArray(arr)) {
        // Convert empty placeholder object created for previous key into array
        if (parent.parentContainer && parent.parentKey !== undefined &&
            typeof arr === 'object' && arr !== null && Object.keys(arr).length === 0) {
          arr = [];
          parent.parentContainer[parent.parentKey] = arr;
          parent.container = arr;
        } else {
          errors.push({ line: lineNo, message: `Dòng ${lineNo}: Mục mảng "- " không khớp với container cha.` });
          continue;
        }
      }

      const itemBody = trimmed === '-' ? '' : trimmed.slice(2).trim();
      if (!itemBody) {
        const obj = {};
        arr.push(obj);
        stack.push({ indent, container: obj });
        continue;
      }

      // Check `- key: value`
      const kvMatch = itemBody.match(/^([^"':\s][^:]*|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/);
      if (kvMatch) {
        const k = kvMatch[1].replace(/^["']|["']$/g, '');
        const vRaw = kvMatch[2];
        const obj = {};
        if (vRaw === undefined || stripInlineComment(vRaw).trim() === '') {
          obj[k] = {};
          arr.push(obj);
          stack.push({ indent, container: obj });
          stack.push({ indent: indent + 2, container: obj[k], parentContainer: obj, parentKey: k });
        } else {
          obj[k] = parseScalar(vRaw, lineNo, warnings);
          arr.push(obj);
          stack.push({ indent, container: obj });
        }
      } else {
        arr.push(parseScalar(itemBody, lineNo, warnings));
      }
      continue;
    }

    // Key: value line
    const colonIdx = findKeyColonIndex(trimmed);
    if (colonIdx === -1) {
      errors.push({ line: lineNo, message: `Dòng ${lineNo}: Không tìm thấy dấu ":" phân tách key/value -> "${trimmed.slice(0, 60)}"` });
      continue;
    }

    let key = trimmed.slice(0, colonIdx).trim();
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
      key = key.slice(1, -1);
    }
    const rest = trimmed.slice(colonIdx + 1);
    const restClean = stripInlineComment(rest).trim();

    if (typeof parent.container !== 'object' || parent.container === null || Array.isArray(parent.container)) {
      errors.push({ line: lineNo, message: `Dòng ${lineNo}: Không thể gán khóa "${key}" vào mảng hoặc giá trị đơn.` });
      continue;
    }

    // Block scalar | or >
    if (restClean === '|' || restClean === '|-' || restClean === '>' || restClean === '>-') {
      const blockLines = [];
      let blockIndent = null;
      while (idx + 1 < lines.length) {
        const nextRaw = lines[idx + 1];
        if (!nextRaw.trim()) {
          blockLines.push('');
          idx++;
          continue;
        }
        const nextInd = nextRaw.match(/^ */)[0].length;
        if (nextInd <= indent) break;
        if (blockIndent === null) blockIndent = nextInd;
        blockLines.push(nextRaw.slice(Math.min(blockIndent, nextInd)));
        idx++;
      }
      parent.container[key] = restClean.startsWith('>')
        ? blockLines.join(' ').trim()
        : blockLines.join('\n').trimEnd();
      continue;
    }

    // Nested object/array follows
    if (restClean === '') {
      const child = {};
      parent.container[key] = child;
      stack.push({ indent, container: child, parentContainer: parent.container, parentKey: key });
    } else {
      parent.container[key] = parseScalar(rest, lineNo, warnings);
    }
  }

  return { data: root, warnings, errors, rawYaml: yamlText };
}

function findKeyColonIndex(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      if (i === line.length - 1 || /\s/.test(line[i + 1])) {
        return i;
      }
    }
  }
  return -1;
}
