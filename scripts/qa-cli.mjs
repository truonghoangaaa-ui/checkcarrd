#!/usr/bin/env node
/**
 * ST Card Studio — QA CLI
 * Kiểm định card/worldbook (.json hoặc .png) theo chuẩn QA hạng mục 0–7
 *
 *   node scripts/qa-cli.mjs <file...> [--md] [--json] [--min=INFO|MINOR|MAJOR|BLOCKER]
 *   (mặc định --min=MINOR; thêm --min=INFO để xem cả gợi ý)
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { normalizeCardData, parsePngCardBuffer } from '../public/js/card-parser.js';
import { runFullQaAudit, formatQaMarkdownReport } from '../public/js/qa-engine.js';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
const asMd = args.includes('--md');
const asJson = args.includes('--json');
const minArg = (args.find((a) => a.startsWith('--min=')) || '').split('=')[1];
const RANK = { INFO: 0, MINOR: 1, MAJOR: 2, BLOCKER: 3 };
const minRank = RANK[(minArg || 'MINOR').toUpperCase()];
if (minRank === undefined) {
  console.error(`✖ --min=${minArg} không hợp lệ. Dùng một trong: ${Object.keys(RANK).join(', ')}`);
  process.exit(2);
}

if (!files.length) {
  console.log('Cách dùng: node scripts/qa-cli.mjs <card.json|card.png ...> [--md] [--json] [--min=MAJOR]');
  process.exit(2);
}

let worst = 0;
for (const file of files) {
  let json;
  try {
    const buf = await readFile(file);
    if (/\.png$/i.test(file)) {
      json = parsePngCardBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)).json;
    } else {
      json = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
    }
  } catch (err) {
    console.error(`✖ ${file}: không đọc được (${err.message})`);
    worst = Math.max(worst, 3);
    continue;
  }
  const card = normalizeCardData(json, { filename: basename(file) });
  const t0 = performance.now();
  const qa = runFullQaAudit(card);
  const ms = Math.round(performance.now() - t0);
  const issues = qa.issues.filter((i) => RANK[i.severity] >= minRank);

  if (asJson) {
    console.log(JSON.stringify({ file, ms, counts: qa.counts, passed: qa.passed, arch: qa.arch, issues }, null, 2));
  } else if (asMd) {
    console.log(formatQaMarkdownReport(card, qa, { minSeverity: Object.keys(RANK)[minRank] }));
  } else {
    const entries = card.data.character_book?.entries?.length || 0;
    const c = qa.counts;
    console.log(`\n■ ${basename(file)} — ${entries} mục Worldbook — ${ms}ms`);
    console.log(`  ${qa.passed ? 'ĐẠT' : 'CẦN SỬA'} — BLOCKER ${c.BLOCKER} · MAJOR ${c.MAJOR} · MINOR ${c.MINOR} · gợi ý ${c.INFO}`);
    for (const i of issues) {
      const n = i.occurrences.length;
      console.log(`\n  [${i.severity}] [Hạng mục ${i.category}] ${i.title}`);
      if (i.location) console.log(`      Vị trí : ${i.location}${n > 1 ? ` (và ${n - 1} chỗ khác)` : ''}`);
      if (i.excerpt?.hit) console.log(`      Đoạn   : ${`${i.excerpt.pre}${i.excerpt.hit}${i.excerpt.post}`.replace(/\s+/g, ' ').trim()}`);
      console.log(`      Lỗi    : ${i.detail}`);
      if (i.suggestion) console.log(`      Sửa    : ${i.suggestion}`);
    }
  }
  if (qa.counts.BLOCKER) worst = Math.max(worst, 2);
  else if (qa.counts.MAJOR) worst = Math.max(worst, 1);
}
process.exit(worst >= 2 ? 1 : 0);
