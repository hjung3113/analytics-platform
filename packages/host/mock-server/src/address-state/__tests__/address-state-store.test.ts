import { readFileSync } from 'node:fs';
import { URL as FileURL } from 'node:url';
import { expect, it } from 'vitest';
import { addressStateId, ADDRESS_STATE_TTL_MS, SHARE_SNAPSHOT_HREF_MAX_BYTES } from '@ap/contracts';
import { createMockAddressStateServer } from '../address-state-store';

const vectors = JSON.parse(readFileSync(new FileURL('../../../../../sdk/contracts/src/links/__fixtures__/address-state-vectors.json', import.meta.url), 'utf8')) as {
  name: string; href: string; suffix: string; count: number; id: string;
}[];

const href = '/mars/report?v=1&tag=fixture';
const actor = { userId: 'writer', workspaceId: 'team' };
const missing = { ok: false, reason: 'unavailable' };

function setup() {
  let now = 0;
  const server = createMockAddressStateServer({ now: () => now, menuIdFor: () => 'report' });
  return {
    writer: server.connect(() => actor),
    other: server.connect(() => ({ ...actor, userId: 'reader' })),
    foreign: server.connect(() => ({ ...actor, workspaceId: 'other-team' })),
    setNow: (value: number) => { now = value; },
  };
}

it.each(vectors)('recomputes the shared $name vector on put', async ({ href: value, suffix, count, id }) => {
  const { writer } = setup();
  await expect(writer.put(value + suffix.repeat(count))).resolves.toEqual({ ok: true, value: { id } });
});

it('refuses a mismatched supplied id without creating a row', async () => {
  const { writer } = setup();
  const id = '0000000000000000';
  await expect(writer.put(href, { id })).resolves.toEqual({ ok: false, reason: 'invalid' });
  await expect(writer.open(id)).resolves.toEqual(missing);
  await expect(writer.open(addressStateId(href))).resolves.toEqual(missing);
});

it('refuses opens from another workspace', async () => {
  const { writer, foreign } = setup();
  await writer.put(href);
  await expect(foreign.open(addressStateId(href))).resolves.toEqual(missing);
});

it('opens at the storage limit and refuses one byte beyond it', async () => {
  const { writer, other } = setup();
  const long = href + 'x'.repeat(SHARE_SNAPSHOT_HREF_MAX_BYTES - href.length);
  await expect(writer.put(long)).resolves.toEqual({ ok: true, value: { id: addressStateId(long) } });
  await expect(other.open(addressStateId(long))).resolves.toEqual({ ok: true, value: { menuId: 'report', href: long } });
  await expect(writer.put(long + 'x')).resolves.toEqual({ ok: false, reason: 'invalid' });
});

it('expires at 400 days of inactivity', async () => {
  const { writer, other, setNow } = setup();
  await writer.put(href);
  setNow(ADDRESS_STATE_TTL_MS);
  await expect(other.open(addressStateId(href))).resolves.toEqual(missing);
});

it.each(['put', 'open'] as const)('rejects a cancelled %s without renewing the address', async operation => {
  const { writer, other, setNow } = setup();
  const id = addressStateId(href);
  await writer.put(href);
  setNow(ADDRESS_STATE_TTL_MS - 1);
  const controller = new AbortController();
  const reason = new Error('aborted');
  controller.abort(reason);
  const result = operation === 'put'
    ? writer.put(href, { signal: controller.signal })
    : other.open(id, controller.signal);
  await expect(result).rejects.toBe(reason);
  setNow(ADDRESS_STATE_TTL_MS);
  await expect(other.open(id)).resolves.toEqual(missing);
});

it.each(['open', 'put'] as const)('extends expiry on %s', async operation => {
  const { writer, other, setNow } = setup();
  const id = addressStateId(href);
  await writer.put(href);
  setNow(ADDRESS_STATE_TTL_MS - 1);
  if (operation === 'open') await other.open(id);
  else await writer.put(href);
  setNow(ADDRESS_STATE_TTL_MS);
  await expect(other.open(id)).resolves.toEqual({ ok: true, value: { menuId: 'report', href } });
});
