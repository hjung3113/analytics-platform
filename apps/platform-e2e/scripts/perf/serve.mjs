// Static file server for one built app (a `dist` directory of a production build). Never the dev server.
// Mirrors what a static host does: hashed assets are immutable, `index.html` revalidates, unknown paths get the SPA shell.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ico': 'image/x-icon', '.map': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};

/** Serves `root` on 127.0.0.1 at a free port. Resolves to `{ url, close }`. */
export const serveStatic = root => new Promise((resolve, reject) => {
  if (!existsSync(join(root, 'index.html'))) throw new Error(`No built app in ${root}: expected an index.html (a production build's dist directory)`);
  const server = createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      let file = normalize(join(root, pathname));
      // A path that escaped `root` gets the shell, never a file outside the build.
      if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) file = join(root, 'index.html');
      let ok = false;
      try { ok = statSync(file).isFile(); } catch { /* falls through to the shell */ }
      if (!ok) file = join(root, 'index.html');
      const ext = extname(file);
      const immutable = file.includes(`${sep}assets${sep}`) || /\.[0-9a-zA-Z_-]{8,}\.[a-z0-9]+$/.test(file);
      response.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
      response.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=0');
      if (request.method === 'HEAD') { response.end(); return; }
      createReadStream(file).on('error', error => { response.statusCode = 500; console.error('static server:', request.url, String(error)); response.end(String(error)); }).pipe(response);
    } catch (error) {
      response.statusCode = 500;
      response.end(String(error));
    }
  });
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise(done => { server.closeAllConnections?.(); server.close(done); }) });
  });
});
