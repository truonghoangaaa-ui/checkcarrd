#!/usr/bin/env node
/**
 * Static server không phụ thuộc cho thư mục public/ — dùng khi không có wrangler.
 *   node scripts/serve.mjs [port]
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleFetchPage } from '../src/fetch-page.js';

const root = resolve(fileURLToPath(new URL('../public/', import.meta.url)));
const port = Number(process.argv[2] || process.env.PORT || 8788);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

http
  .createServer(async (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (urlPath === '/api/fetch-page') {
      const page = await handleFetchPage(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers }));
      res.writeHead(page.status, Object.fromEntries(page.headers));
      res.end(Buffer.from(await page.arrayBuffer()));
      return;
    }
    const file = normalize(join(root, urlPath.endsWith('/') ? `${urlPath}index.html` : urlPath));
    if (!file.startsWith(root)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  })
  .listen(port, '127.0.0.1', () => console.log(`ST Card Studio: http://localhost:${port}`));
