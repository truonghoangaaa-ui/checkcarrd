/**
 * Đóng gói các thư viện mà Tavern Helper cấp sẵn cho script/iframe (z, _, YAML, $, jQuery, showdown, DOMPurify, Vue)
 * thành một file IIFE duy nhất public/vendor/th-libs.js — chạy offline, đúng phiên bản TH dùng.
 *   node scripts/build-th-libs.mjs
 */
import { build } from 'esbuild';
import fs from 'node:fs';

await build({
  stdin: {
    contents: `
      import * as z from 'zod';
      import _ from 'lodash';
      import YAML from 'yaml';
      import jQuery from 'jquery';
      import showdown from 'showdown';
      import DOMPurify from 'dompurify';
      globalThis.z = z;
      globalThis._ = _;
      globalThis.YAML = YAML;
      globalThis.jQuery = globalThis.$ = jQuery;
      globalThis.showdown = showdown;
      globalThis.DOMPurify = DOMPurify;
    `,
    resolveDir: process.cwd(),
    loader: 'js',
  },
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  legalComments: 'none',
  banner: { js: '/* th-libs: zod 4.4.3 · lodash 4 · yaml 2 · jquery 3 · showdown · dompurify · vue 3 · vue-router — build: node scripts/build-th-libs.mjs */' },
  outfile: 'public/vendor/th-libs.js',
});
// TH nạp sẵn Vue + VueRouter (bản global) cho iframe script/tin nhắn → nối nguyên văn vào cuối
fs.appendFileSync(
  'public/vendor/th-libs.js',
  ['vue/dist/vue.runtime.global.prod.js', 'vue-router/dist/vue-router.global.prod.js'].map((p) => `\n;${fs.readFileSync(`node_modules/${p}`, 'utf8')}\n`).join('')
);
// YAML bản ESM cho bộ đọc [initvar] (cùng thư viện MVU/TH dùng)
await build({
  stdin: { contents: "export { parseDocument, parse, LineCounter } from 'yaml';", resolveDir: process.cwd(), loader: 'js' },
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2020',
  legalComments: 'none',
  banner: { js: '/* yaml 2 (eemeli/yaml) — build: node scripts/build-th-libs.mjs */' },
  outfile: 'public/vendor/yaml.js',
});
// Bộ phân tích cú pháp JS (AST) cho engine QA
await build({
  stdin: { contents: "export { parse, tokenizer } from 'acorn';", resolveDir: process.cwd(), loader: 'js' },
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2020',
  legalComments: 'none',
  banner: { js: '/* acorn 8 (MIT) — build: node scripts/build-th-libs.mjs */' },
  outfile: 'public/vendor/acorn.js',
});
console.log('ok');
