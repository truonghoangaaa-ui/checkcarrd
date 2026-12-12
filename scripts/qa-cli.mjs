#!/usr/bin/env node
/**
 * ST Card Studio — QA CLI
 * Chạy kiểm toán QA 0–7 (chuẩn card/QA.md) trên một hoặc nhiều file card/worldbook .json hoặc .png
 *
 *   node scripts/qa-cli.mjs <file...> [--md] [--json] [--min=MINOR|MAJOR|CRITICAL]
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
const RANK = { MINOR: 0, MAJOR: 1, CRITICAL: 2 };
const minRank = RANK[(minArg || 'MINOR').toUpperCase()] ?? 0;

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
  qa.issues = qa.issues.filter((i) => (RANK[i.severity] ?? 0) >= minRank);

  if (asJson) {
    console.log(JSON.stringify({ file, ms, counts: qa.counts, issues: qa.issues }, null, 2));
  } else if (asMd) {
    console.log(formatQaMarkdownReport(card, qa));
  } else {
    const entries = card.data.character_book?.entries?.length || 0;
    console.log(`\n■ ${basename(file)} — ${entries} entries — ${ms}ms`);
    console.log(`  CRITICAL ${qa.counts.CRITICAL} · MAJOR ${qa.counts.MAJOR} · MINOR ${qa.counts.MINOR} → ${qa.passed ? 'PASS' : 'CẦN SỬA'}`);
    for (const i of qa.issues) {
      console.log(`  [${i.severity}] ${i.categoryLabel} · ${i.title}`);
      if (i.location) console.log(`      @ ${i.location}`);
    }
  }
  if (qa.counts.CRITICAL) worst = Math.max(worst, 2);
  else if (qa.counts.MAJOR) worst = Math.max(worst, 1);
}
process.exit(worst >= 2 ? 1 : 0);
