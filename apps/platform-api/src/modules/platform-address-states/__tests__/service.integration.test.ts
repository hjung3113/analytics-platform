import { ADDRESS_STATE_TTL_MS, SHARE_SNAPSHOT_HREF_MAX_BYTES } from '@ap/contracts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import vectors from '../../../../../../packages/sdk/contracts/src/links/__fixtures__/address-state-vectors.json' with { type: 'json' };
import { createDb, type DbHandle } from '../../../db/client.js';
import { seedSecondWorkspace } from '../../../test-support/seed-second-workspace.js';
import { createAddressStateService } from '../service.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const hasSeedWorkspace = Boolean(process.env.WORKSPACE_ID);
const workspaceId = randomUUID();
const initialTime = Date.UTC(2030, 0, 1);
const day = 24 * 60 * 60 * 1000;
const marker = randomUUID();
const sample = { menuId: 'report', href: `/mars/report?v=1&test=${marker}` };
const unavailable = { ok: false, reason: 'unavailable' };
const invalid = { ok: false, reason: 'invalid' };

describe.skipIf(!appUrl || !migrateUrl || !hasSeedWorkspace)('address state persistence', () => {
  let appDb: DbHandle;
  let migrateDb: DbHandle;
  let service: ReturnType<typeof createAddressStateService>;
  let foreignWorkspaceId: string;
  let clock = initialTime;

  beforeAll(async () => {
    appDb = createDb(appUrl);
    migrateDb = createDb(migrateUrl);
    foreignWorkspaceId = (await seedSecondWorkspace(migrateDb)).workspaceId;
    await migrateDb.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [workspaceId, 'Address state service test']);
    service = createAddressStateService({ db: appDb.db, now: () => clock });
  });
  beforeEach(async () => {
    clock = initialTime;
    await appDb.pool.query('delete from platform.address_states where workspace_id = $1', [workspaceId]);
  });
  afterAll(async () => {
    try {
      await appDb?.pool.query('delete from platform.address_states where workspace_id = $1', [workspaceId]);
      await migrateDb?.pool.query('delete from core.workspaces where id = $1', [workspaceId]);
    } finally {
      await appDb?.close();
      await migrateDb?.close();
    }
  });

  async function put(href = sample.href) {
    const result = await service.put(workspaceId, { ...sample, href });
    if (!result.ok) throw new Error(`put refused: ${result.reason}`);
    return result.value.id;
  }

  async function rows(id: string) {
    return (await appDb.pool.query(
      'select href, created_at, last_used_at from platform.address_states where workspace_id = $1 and id = $2',
      [workspaceId, id],
    )).rows;
  }

  it.each(vectors)('uses the exact UTF-8 bytes for the $name hash vector', async ({ href, suffix, count, id }) => {
    expect(await put(href + suffix.repeat(count))).toBe(id);
  });

  it('refuses a mismatched claimed ID', async () => {
    expect(await service.put(workspaceId, { ...sample, id: '0000000000000000' })).toEqual(invalid);
  });

  it('keeps one row and the creation time on repeat put', async () => {
    const id = await put();
    clock += day;
    expect(await put()).toBe(id);
    expect(await rows(id)).toEqual([{ href: sample.href, created_at: new Date(initialTime), last_used_at: new Date(clock) }]);
  });

  it('keeps a different workspace from opening the stored row', async () => {
    expect(await service.open(foreignWorkspaceId, await put())).toEqual(unavailable);
  });

  it('deletes an expired row when opened exactly at 400 days', async () => {
    const id = await put();
    clock += ADDRESS_STATE_TTL_MS;
    expect(await service.open(workspaceId, id)).toEqual(unavailable);
    expect(await rows(id)).toEqual([]);
  });

  it('extends life when opened on day 399, allowing another open on day 401', async () => {
    const id = await put();
    clock += 399 * day;
    expect(await service.open(workspaceId, id)).toEqual({ ok: true, value: sample });
    expect(await rows(id)).toMatchObject([{ last_used_at: new Date(clock) }]);
    clock = initialTime + 401 * day;
    expect(await service.open(workspaceId, id)).toEqual({ ok: true, value: sample });
  });

  it('stores exactly 64 KiB of UTF-8 and refuses one more byte', async () => {
    const prefix = sample.href + '&tag=';
    const remaining = SHARE_SNAPSHOT_HREF_MAX_BYTES - Buffer.byteLength(prefix);
    const href = prefix + '가'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
    expect(await rows(await put(href))).toMatchObject([{ href }]);
    expect(await service.put(workspaceId, { ...sample, href: href + 'x' })).toEqual(invalid);
  });

  it('sweeps the workspace on put and lets the retention job remove idle rows', async () => {
    const swept = await put(sample.href + '&sweep=put');
    clock += ADDRESS_STATE_TTL_MS;
    const live = await put(sample.href + '&sweep=live');
    expect(await rows(swept)).toEqual([]);

    clock = initialTime;
    const idle = await put(sample.href + '&sweep=job');
    clock += ADDRESS_STATE_TTL_MS;
    await service.purgeExpired(workspaceId);
    expect(await rows(idle)).toEqual([]);
    expect(await rows(live)).toHaveLength(1);
  });

  it('measures service latency and deduplicates 1,000 puts of 100 distinct addresses', async () => {
    const puts: number[] = [];
    const opens: number[] = [];
    const ids = new Set<string>();
    const hrefs = Array.from({ length: 100 }, (_, i) => sample.href + '&measurement=' + i);
    for (let i = 0; i < 1_000; i++) {
      const href = hrefs[i % hrefs.length];
      const beforePut = performance.now();
      const id = await put(href);
      if (i < 200) puts.push(performance.now() - beforePut);
      ids.add(id);
      if (i >= 200) continue;
      const beforeOpen = performance.now();
      const opened = await service.open(workspaceId, id);
      opens.push(performance.now() - beforeOpen);
      if (!opened.ok) throw new Error('benchmark open refused a stored address');
    }
    const count = (await appDb.pool.query(
      'select id from platform.address_states where workspace_id = $1 and href = any($2)', [workspaceId, hrefs],
    )).rowCount;
    expect(ids.size).toBe(100);
    expect(count).toBe(100);
    const summarize = (times: number[]) => {
      times.sort((a, b) => a - b);
      return { p50: times[99], p95: times[189], samples: times.length };
    };
    console.info('Address state service timings (ms)', { put: summarize(puts), open: summarize(opens), count });
  }, 30_000);
});
