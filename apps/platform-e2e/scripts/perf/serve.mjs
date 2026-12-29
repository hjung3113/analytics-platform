// Static file server for one built app (a `dist` directory of a production build). Never the dev server.
// Mirrors what the production edge does (`ops/platform-api/edge/nginx.conf`): gzip level 6 for text files, hashed assets are
// immutable, `index.html` revalidates, unknown paths get the SPA shell. Files are compressed before the first request, so a
// measured load never waits for the compressor.
import { createServer } from 'node:http';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ico': 'image/x-icon', '.map': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSED = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);

/** Every non-mock build writes it (`apps/platform-web/scripts/menu-declaration-snapshot.ts`), a mock build never does. */
const SNAPSHOT = 'menu-declarations.snapshot.json';

/** The build kind of a dist directory: a production build asks a server for its session, a mock build carries its own. */
export const buildKindOf = root => (existsSync(join(root, SNAPSHOT)) ? 'production' : 'mock');

export const BOOTSTRAP_PATH = '/api/v1/platform/bootstrap';

/**
 * The server side of a production build: a synthetic signed-in session with every declared permission (the shape
 * `packages/host/http-adapter/src/validate.ts` checks) and a plain 404 for the rest, each after `serverMs`.
 */
function platformApi(root, serverMs) {
  const { menus, permissions = [] } = JSON.parse(readFileSync(join(root, SNAPSHOT), 'utf8'));
  const bootstrap = JSON.stringify({
    session: {
      user: { id: 'perf-user', name: 'Perf User', title: { ko: '사용자', en: 'User' }, permissions: [...new Set([...menus.map(menu => menu.permission), ...permissions])].sort() },
      scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }], // the Scope the action addresses name
    },
    publishedMetrics: [],
    defaultRangeTo: '2026-09-26T09:00:00',
    sessionVersion: 'perf-1',
    csrfToken: 'perf-token',
  });
  return (pathname, response) => {
    if (!/^\/(api|auth)\//.test(pathname)) return false;
    const found = pathname === BOOTSTRAP_PATH;
    const answer = () => {
      response.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(found ? bootstrap : '{"code":"not_found"}');
    };
    if (serverMs > 0) setTimeout(answer, serverMs);
    else answer();
    return true;
  };
}

/** Serves `root` on 127.0.0.1 at a free port, a production build with its synthetic session. Resolves to `{ url, close }`. */
export const serveStatic = (root, { build = 'mock', serverMs = 0 } = {}) => new Promise((resolve, reject) => {
  if (!existsSync(join(root, 'index.html'))) throw new Error(`No built app in ${root}: expected an index.html (a production build's dist directory)`);
  const api = build === 'production' ? platformApi(root, serverMs) : null;
  const gzipped = new Map();
  for (const entry of readdirSync(root, { recursive: true })) {
    const file = join(root, entry);
    if (COMPRESSED.has(extname(file)) && statSync(file).isFile()) gzipped.set(file, gzipSync(readFileSync(file), { level: 6 }));
  }
  const server = createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      if (api?.(pathname, response)) return;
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
      const body = /\bgzip\b/.test(request.headers['accept-encoding'] ?? '') ? gzipped.get(file) : undefined;
      if (body) { response.setHeader('Content-Encoding', 'gzip'); response.setHeader('Vary', 'Accept-Encoding'); response.setHeader('Content-Length', body.length); }
      if (request.method === 'HEAD') { response.end(); return; }
      if (body) { response.end(body); return; }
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
