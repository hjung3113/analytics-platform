/** Serves one built directory behind the platform server's real transport, headers included. Run from apps/platform-api: `tsx csp-server.ts <dir> <port>`. */
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
// eslint-disable-next-line ap/no-relative-package-escape -- The headers must come from the real transport, which platform-api does not export; only this measurement reads it.
import { createCoreFastifyApp } from '../../../platform-api/src/composition/core-transport.ts';

const [dir = '', port = '0'] = process.argv.slice(2);
const app = await createCoreFastifyApp({ config: { NODE_ENV: 'test', PUBLIC_ATTACHMENT_ORIGIN: "'self'", TRUSTED_PROXY_HOPS: 0, HTTP_REQUEST_TIMEOUT_MS: 30_000 } as never, db: {} as never });
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
app.get('/*', { config: { public: true } } as never, async (request, reply) => {
  const path = normalize(new URL(request.url, 'http://x').pathname);
  return reply.type(TYPES[extname(path)] ?? 'application/octet-stream').send(readFileSync(join(dir, path)));
});
await app.listen({ host: '127.0.0.1', port: Number(port) });
console.log('ready');
