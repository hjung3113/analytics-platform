import type { IncomingMessage } from 'node:http';
import type { Connect, Plugin } from 'vite';
import { isRecord, SHARE_SNAPSHOT_HREF_MAX_BYTES } from '@ap/contracts';
import { createMockAddressStateServer, USERS } from '@ap/mock-server';
import { MOCK_ADDRESS_STATE_PATH, type MockAddressCommand } from './mock-address-state-transport';

// A Unicode escape can occupy six JSON bytes per character. The store checks the decoded href limit.
const MAX_BODY_BYTES = SHARE_SNAPSHOT_HREF_MAX_BYTES * 6 + 1024;

async function readCommand(req: IncomingMessage): Promise<MockAddressCommand | undefined> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!isRecord(body)) return;
  if (body.op === 'open' && typeof body.id === 'string') return { op: body.op, id: body.id };
  if (body.op === 'put' && typeof body.href === 'string' && (body.id === undefined || typeof body.id === 'string')) {
    return { op: body.op, href: body.href, id: body.id };
  }
}

/** One Vite mock server represents one synthetic workspace across tabs and isolated browser contexts. */
export function mockAddressStatePlugin(): Plugin {
  const store = createMockAddressStateServer();
  const attach = (server: { config: { base: string }; middlewares: Connect.Server }) => {
    const endpoint = server.config.base + MOCK_ADDRESS_STATE_PATH;
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== endpoint) return next();
      const userId = req.headers['x-mock-actor'];
      const fetchSite = req.headers['sec-fetch-site'];
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json'
        || (fetchSite !== undefined && fetchSite !== 'same-origin')
        || typeof userId !== 'string' || !Object.hasOwn(USERS, userId)) {
        res.writeHead(400).end();
        return;
      }
      try {
        const command = await readCommand(req);
        if (!command) {
          res.writeHead(400).end();
          return;
        }
        const session = store.connect(() => ({ userId, workspaceId: 'mock' }));
        const result = command.op === 'put'
          ? await session.put(command.href, { id: command.id })
          : await session.open(command.id);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result));
      } catch {
        res.writeHead(400).end();
      }
    });
  };
  // The preview server of the contract suite's build needs the same endpoint as the dev server.
  return { name: 'mock-address-state', configureServer: attach, configurePreviewServer: attach };
}
