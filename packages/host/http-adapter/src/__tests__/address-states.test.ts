import { addressStateId } from '@ap/contracts';
import { describe, expect, it } from 'vitest';
import { bootstrapHttpAdapter } from '../index.js';
import { bootstrapBody, hang, json, server, type Handler } from './test-support.js';

const href = '/mars/report?v=1&tag=B&tag=A';
const id = addressStateId(href);
const path = '/api/v1/platform/address-states/commands';

async function connect(handler: Handler, bootstrap: () => Response = () => json(bootstrapBody()), onSessionLost?: () => void) {
  const remote = server(call => call.path.endsWith('/bootstrap') ? bootstrap() : handler(call));
  const ready = await bootstrapHttpAdapter({
    fetch: remote.fetch, timeoutMs: 500, onSessionLost,
    addressStateMenuIdFor: pathname => pathname === '/mars/report' ? 'report' : undefined,
  });
  if (ready.kind !== 'ready') throw new Error('bootstrap failed');
  return { ...remote, store: ready.addressStates };
}

describe('HTTP address state store', () => {
  it.each(['put', 'open'] as const)('aborts the %s fetch and settles the operation', async op => {
    const controller = new AbortController();
    const { store, sent } = await connect(call => {
      queueMicrotask(() => controller.abort());
      return hang(call);
    });
    const pending = op === 'put' ? store.put(href, { signal: controller.signal }) : store.open(id, controller.signal);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent()[0]?.init.signal?.aborted).toBe(true);
    await expect(store.open('bad', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(store.put(href, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent()).toHaveLength(1);
  });

  it('rejects session loss and stops sending commands once loss is confirmed', async () => {
    let expired = false;
    let confirmLoss = () => {};
    const lost = new Promise<void>(resolve => { confirmLoss = resolve; });
    const { store, sent } = await connect(
      () => json({}, { status: 401 }),
      () => expired ? json({}, { status: 401 }) : json(bootstrapBody()),
      confirmLoss,
    );
    expired = true;
    await expect(store.open(id)).rejects.toMatchObject({ message: 'session_expired' });
    await lost;
    await expect(store.put(href)).rejects.toMatchObject({ message: 'session_expired' });
    expect(sent()).toHaveLength(1);
  });

  it('sends the registry menu ID and CSRF and preserves the typed domain refusals', async () => {
    const { store, sent } = await connect(call => json({
      ok: false, reason: (call.body as { op: string }).op === 'put'
        ? 'conflict' : 'unavailable',
    }));
    await expect(store.put(href, { id })).resolves.toEqual({ ok: false, reason: 'conflict' });
    await expect(store.open(id)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(sent()).toMatchObject([
      { path, method: 'POST', body: { version: 1, op: 'put', id, href, menuId: 'report' } },
      { path, method: 'POST', body: { version: 1, op: 'open', id } },
    ]);
    expect(sent().map(call => new Headers(call.headers).get('x-csrf-token'))).toEqual(['t1', 't1']);
  });
});
