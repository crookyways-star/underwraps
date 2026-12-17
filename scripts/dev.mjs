import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import handler from '../api/exchange.js';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const config = JSON.parse(
  await readFile(new URL('../vercel.json', import.meta.url)),
);
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
};
export function developmentServer(api = handler) {
  return createServer(async (req, res) => {
    for (const h of config.headers[0].headers) res.setHeader(h.key, h.value);
    try {
      const pathname = decodeURIComponent(
        new URL(req.url, 'http://localhost').pathname,
      );
      if (pathname === '/api/exchange') return await api(req, res);
      const file = path.resolve(
        root,
        '.' + (pathname === '/' ? '/index.html' : pathname),
      );
      if (
        !file.startsWith(root) ||
        !mime[path.extname(file)] ||
        req.method !== 'GET'
      ) {
        res.writeHead(404).end();
        return;
      }
      const data = await readFile(file);
      res.setHeader('Content-Type', mime[path.extname(file)]);
      res.end(data);
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
}
if (import.meta.filename === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT || 3000);
  developmentServer().listen(port, '127.0.0.1', () =>
    console.log('UnderWraps at http://localhost:' + port),
  );
}
