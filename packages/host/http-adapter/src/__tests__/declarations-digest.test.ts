import type { MenuAction, PlatformAdapter } from '@ap/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpAdapterOptions } from '../index.js';
import { ACTION_OK, ENVELOPE, json, ready } from './test-support.js';

const HEADER = 'X-Platform-Declarations';
const DIGEST = `sha256:${'0a'.repeat(32)}`;
const OTHER = `sha256:${'1b'.repeat(32)}`;
const ACTION: MenuAction = { action: 'g.n', context: {}, input: {}, idempotencyKey: '7b6c1d6e-0000-4000-8000-000000000000', expectedVersion: 'v-1' };

const page = (content: string | null) => vi.stubGlobal('document', {
  querySelector: (selector: string) => (selector === 'meta[name="ap-declarations"]' && content !== null ? { content } : null),
});
async function headers(call: (adapter: PlatformAdapter) => unknown, options?: HttpAdapterOptions) {
  const { adapter, sent } = await ready(({ path }) => json(path.endsWith('/menu-action') || path.endsWith('/notices/delete') ? ACTION_OK : ENVELOPE), options);
  await call(adapter);
  expect(sent()).toHaveLength(1);
  return sent()[0]!.headers;
}
const query = (adapter: PlatformAdapter) => adapter.menuQuery({ endpoint: 'e', context: {}, params: {} });

afterEach(() => vi.unstubAllGlobals());

describe('declaration digest header (#4459)', () => {
  it('goes out with a menu query, from the option or from the page; the option wins', async () => {
    expect((await headers(query, { declarationsDigest: DIGEST }))[HEADER]).toBe(DIGEST);
    page(OTHER);
    expect((await headers(query))[HEADER]).toBe(OTHER);
    expect((await headers(query, { declarationsDigest: DIGEST }))[HEADER]).toBe(DIGEST);
  });

  it('goes out with a menu action beside the write headers', async () => {
    expect(await headers(adapter => adapter.menuAction(ACTION), { declarationsDigest: DIGEST }))
      .toMatchObject({ [HEADER]: DIGEST, 'Idempotency-Key': ACTION.idempotencyKey, 'If-Match': 'v-1', 'X-CSRF-Token': 't1' });
  });

  it.each<[string, (adapter: PlatformAdapter) => unknown]>([
    ['another envelope read', adapter => adapter.getEntity({ type: 'equipment', id: 'E1', scopeId: 's' })],
    ['a port read', adapter => adapter.lookupPeople(['u1']).catch(() => undefined)],
    ['another write', adapter => adapter.deleteNotice({ id: 'N-1', expectedVersion: 'v1', idempotencyKey: 'k' })],
  ])('stays off %s', async (_name, call) => {
    expect(await headers(call, { declarationsDigest: DIGEST })).not.toHaveProperty(HEADER);
  });

  it('stays off the bootstrap read', async () => {
    const { calls } = await ready(() => json(ENVELOPE), { declarationsDigest: DIGEST });
    expect(calls[0]!.headers).not.toHaveProperty(HEADER);
  });

  it.each([
    ['no meta tag', null],
    ['an empty value', ''],
    ['another algorithm', `sha1:${'0'.repeat(40)}`],
    ['upper-case hex', DIGEST.toUpperCase()],
    ['trailing text', `${DIGEST}\nX-Other: 1`],
  ])('is not sent for %s', async (_name, content) => {
    page(content);
    expect(await headers(query)).not.toHaveProperty(HEADER);
    expect(await headers(adapter => adapter.menuAction(ACTION))).not.toHaveProperty(HEADER);
    if (content !== null) expect(await headers(query, { declarationsDigest: content })).not.toHaveProperty(HEADER);
  });

  it('is not sent, and nothing throws, without a document', async () => {
    expect(typeof document).toBe('undefined');
    expect(await headers(query)).not.toHaveProperty(HEADER);
  });
});
