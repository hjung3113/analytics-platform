import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue, PreferencesSnapshot } from '@ap/contracts';
import { memoryStorage, testAdapter, testSession } from '../../testing';
import { createPreferenceController, importFits } from '../preferenceController';
import { collectLegacyPreferences, strictTablePreferences } from '../preferenceLegacy';
import { expectTableEditsReported } from './expectTableEditsReported';

const fakeSha = async (text: string) => Array.from(text).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1_000_000_007, 7).toString(16).padStart(64, '0');
const ok = (data: PreferencesSnapshot) => ({ outcome: 'ok' as const, data, assessments: [], trust: null, correlationId: 'c' });
const bad = () => ({ outcome: 'error' as const, data: null, assessments: [], trust: null, correlationId: 'c' });
const flushAll = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture(options: { server?: Record<string, JsonValue>; importedAt?: string | null; store?: Storage } = {}) {
  let values = { ...(options.server ?? {}) };
  let importedAt = options.importedAt ?? null;
  const calls: string[] = [];
  const imports: Record<string, JsonValue>[] = [];
  const patches: unknown[] = [];
  const gate = { read: null as null | Promise<void> };
  const adapter = testAdapter({
    readPreferences: async () => { calls.push('read'); if (gate.read) await gate.read; return ok({ values, importedAt }); },
    patchPreferences: async patch => { calls.push('patch'); patches.push(patch); for (const k of patch.remove ?? []) delete values[k]; values = { ...values, ...(patch.set ?? {}) }; return ok({ values, importedAt }); },
    importPreferences: async input => { calls.push('import'); imports.push(input.values); if (importedAt === null) { values = { ...input.values, ...values }; importedAt = '2026-10-29T00:00:00Z'; } return ok({ values, importedAt }); },
  });
  const store = options.store ?? memoryStorage();
  return { adapter, store, calls, imports, patches, gate, server: () => values };
}
// The adapter session is the authority for the acting account: a controller made for `userId` needs a session of that user.
const sessionOf = (id: string) => testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } });
const make = (f: ReturnType<typeof fixture>, userId = 'u1') => {
  f.adapter.session = () => sessionOf(userId);
  return createPreferenceController({ adapter: f.adapter, userId, sha256: fakeSha, storage: () => f.store });
};

describe('preference controller lifecycle', () => {
  it('reads first, imports only when importedAt is null, then becomes ready', async () => {
    const f = fixture();
    f.store.setItem('platform:favorites:u1', JSON.stringify(['m1']));
    const c = make(f);
    c.start();
    expect(c.state().status).toBe('loading');
    await flushAll();
    expect(f.calls).toEqual(['read', 'import']);
    expect(f.imports[0]).toEqual({ favorites: ['m1'] });
    expect(c.state().status).toBe('ready');
    expect(c.get('favorites')).toEqual(['m1']);
    // The originals stay: the snapshot ACK cannot say which device committed.
    expect(f.store.getItem('platform:favorites:u1')).toBe(JSON.stringify(['m1']));
  });

  it('never re-imports once importedAt is set (deleted server keys do not come back)', async () => {
    const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: {} });
    f.store.setItem('platform:favorites:u1', JSON.stringify(['old']));
    const c = make(f);
    c.start();
    await flushAll();
    expect(f.calls).toEqual(['read']);
    expect(c.get('favorites')).toBeUndefined();
  });

  it('server values win on import and an empty import still commits the ACK', async () => {
    const f = fixture({ server: { favorites: ['server'] } });
    f.store.setItem('platform:favorites:u1', JSON.stringify(['local']));
    const c = make(f);
    c.start();
    await flushAll();
    expect(f.imports[0]).toEqual({});
    expect(c.get('favorites')).toEqual(['server']);
    expect(c.state().status).toBe('ready');
  });

  it('keeps all local data and assumes nothing when the first read fails', async () => {
    const f = fixture();
    f.adapter.readPreferences = async () => bad();
    f.store.setItem('platform:favorites:u1', JSON.stringify(['m1']));
    const c = make(f);
    c.start();
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'failed', failure: 'read' });
    expect(f.imports).toEqual([]);
    expect(f.store.getItem('platform:favorites:u1')).not.toBeNull();
  });

  it('a throwing or malformed import response is a failure, not an ACK', async () => {
    const f = fixture();
    f.adapter.importPreferences = async () => { throw new Error('down'); };
    const c = make(f);
    c.start();
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'failed', failure: 'import' });
    f.adapter.importPreferences = async () => ok({ values: {}, importedAt: null });
    c.retry();
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'failed', failure: 'import' });
  });

  it('writes made while the read is in flight survive and flush after ready, named keys only', async () => {
    const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: { lang: 'en', favorites: ['a'] } });
    let release!: () => void;
    f.gate.read = new Promise(r => { release = r; });
    const c = make(f);
    c.start();
    c.set('lastScope', 's1');
    c.remove('favorites');
    expect(c.get('lastScope')).toBe('s1');
    expect(f.patches).toEqual([]);
    release();
    await flushAll();
    expect(f.patches).toEqual([{ set: { lastScope: 's1' }, remove: ['favorites'] }]);
    expect(c.get('lang')).toBe('en');
    expect(c.get('favorites')).toBeUndefined();
  });

  it('a newer local edit is not overwritten by an older patch response', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: {} });
    const c = make(f);
    c.start();
    await flushAll();
    let release!: () => void;
    const hold = new Promise<void>(r => { release = r; });
    const inner = f.adapter.patchPreferences;
    f.adapter.patchPreferences = async (p, s) => { await hold; return inner(p, s); };
    c.set('lastScope', 'one');
    await flushAll();
    c.set('lastScope', 'two');
    release();
    await flushAll();
    await flushAll();
    expect(c.get('lastScope')).toBe('two');
    expect(f.server().lastScope).toBe('two');
  });

  it('a failed patch keeps the intent for a retry and reports a recoverable write failure', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: {} });
    const c = make(f);
    c.start();
    await flushAll();
    const inner = f.adapter.patchPreferences;
    f.adapter.patchPreferences = async () => bad();
    c.set('lang', 'en');
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'ready', failure: 'write' });
    expect(c.get('lang')).toBe('en');
    f.adapter.patchPreferences = inner;
    c.retry();
    await flushAll();
    expect(f.server().lang).toBe('en');
    expect(c.state().failure).toBeNull();
  });

  it('stop() invalidates the generation: a late read or patch is ignored', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: { lang: 'en' } });
    let release!: () => void;
    f.gate.read = new Promise(r => { release = r; });
    const c = make(f);
    c.start();
    c.stop();
    release();
    await flushAll();
    expect(c.get('lang')).toBeUndefined();
    expect(c.state().status).toBe('loading');
  });

  it('StrictMode replay (start, stop, start) reads again and ends ready once', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: { lang: 'ko' } });
    const c = make(f);
    c.start(); c.stop(); c.start();
    await flushAll();
    expect(c.state().status).toBe('ready');
    expect(c.get('lang')).toBe('ko');
  });

  it('fires no timers and no writes by itself', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: {} });
      const c = make(f);
      c.start();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(f.patches).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('two devices: the other device wins the import and this device keeps its originals', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z', server: { favorites: ['from-device-b'] } });
    f.store.setItem('platform:favorites:u1', JSON.stringify(['from-device-a']));
    const c = make(f);
    c.start();
    await flushAll();
    expect(f.imports).toEqual([]);
    expect(c.get('favorites')).toEqual(['from-device-b']);
    expect(f.store.getItem('platform:favorites:u1')).toBe(JSON.stringify(['from-device-a']));
  });

  it('switching users after an interrupted import never imports the old user suffixed keys', async () => {
    const f = fixture();
    f.store.setItem('platform:favorites:u1', JSON.stringify(['u1-fav']));
    f.store.setItem('platform:favorites:u2', JSON.stringify(['u2-fav']));
    f.store.setItem('platform:lang', 'en');
    const first = make(f, 'u1');
    first.start();
    first.stop();
    const second = make(f, 'u2');
    second.start();
    await flushAll();
    expect(f.imports.at(-1)).toEqual({ favorites: ['u2-fav'], lang: 'en' });
    expect(f.store.getItem('platform:favorites:u1')).toBe(JSON.stringify(['u1-fav']));
    expect(f.store.getItem('platform:lang')).toBe('en');
  });
});

describe('table keys', () => {
  it('derives a versioned full-SHA key that keeps colons, Unicode and long ids distinct', async () => {
    const c = make(fixture());
    const keys = await Promise.all(['a:b', 'a_b', '표:한글', 'x'.repeat(500)].map(k => c.tableKey(k)));
    for (const key of keys) expect(key).toMatch(/^columns:h1_[0-9a-f]{64}$/);
    expect(new Set(keys).size).toBe(4);
  });

  it('reports a recoverable failure without hashing when WebCrypto is unavailable and holds the import', async () => {
    const f = fixture();
    f.store.setItem('platform:table:metric-catalog', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }));
    const c = createPreferenceController({ adapter: f.adapter, userId: 'u1', sha256: async () => { throw new Error('no crypto'); }, storage: () => f.store });
    c.start();
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'failed', failure: 'import_unavailable' });
    expect(f.imports).toEqual([]);
    expect(f.store.getItem('platform:table:metric-catalog')).not.toBeNull();
  });

  it('setTable stores under the hashed key', async () => {
    const f = fixture({ importedAt: '2026-10-29T00:00:00Z' });
    const c = make(f);
    c.start();
    await flushAll();
    c.setTable('platform:table:metric-catalog', { sizing: { a: 100 } });
    await flushAll();
    const key = await c.tableKey('platform:table:metric-catalog');
    expect(f.server()[key as string]).toEqual({ sizing: { a: 100 } });
  });
});

describe('legacy candidates', () => {
  const table = { sizing: { a: 100 }, visibility: { b: false }, pinning: { left: ['a', '_action'], right: ['_action'] } };
  it('takes only the exact current-user keys, raw lang and namespaced strict tables', async () => {
    const s = memoryStorage();
    s.setItem('platform:favorites:u1', JSON.stringify(['m']));
    s.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'm', url: '/x', at: 1 }, { menuId: 'm', url: 'https://evil', at: 2 }]));
    s.setItem('platform:lastScope:u1', JSON.stringify('s'));
    s.setItem('platform:favorites:u2', JSON.stringify(['other']));
    s.setItem('platform:lang', 'en');
    s.setItem('platform:table:metric-catalog', JSON.stringify(table));
    s.setItem('platform:table:bad', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] }, extra: 1 }));
    s.setItem('equipment-master:columns:v1', JSON.stringify(table));
    s.setItem('hw-time-table:columns:v1:L1', JSON.stringify(table));
    const out = await collectLegacyPreferences(s, 'u1', async raw => `columns:h1_${raw.length}`);
    expect(out.failed).toBe(false);
    expect(out.values).toEqual({
      favorites: ['m'], recents: [{ menuId: 'm', url: '/x', at: 1 }], lastScope: 's', lang: 'en',
      'columns:h1_29': { sizing: { a: 100 }, visibility: { b: false }, pinning: { left: ['a'], right: [] } },
    });
  });

  it.each(['follow', 'on', 'reduce', 'invalid'])('carries a browser motion choice %s only when valid', async choice => {
    const f = fixture();
    f.store.setItem('platform:motion', choice);
    const c = make(f);
    c.start();
    await flushAll();
    expect(f.imports).toEqual([choice === 'invalid' ? {} : { motion: choice }]);
    expect(f.store.getItem('platform:motion')).toBe(choice);
    c.stop();
  });

  it.each([
    ['a built-in name', '"green"', { theme: 'green' }],
    ['an own theme, chart part included', '{"version":1,"from":"blue","chart":{"set":"sample"}}', { theme: { version: 1, from: 'blue', chart: { set: 'sample' } } }],
    ['a name this version does not know', '"dark-violet"', {}],
    ['broken text', '{', {}],
  ])('carries a browser theme choice only when usable: %s, and never the first-paint copy (#4639)', async (_, choice, imported) => {
    const f = fixture();
    f.store.setItem('platform:theme', choice);
    f.store.setItem('platform:theme-last', JSON.stringify({ user: 'u1', theme: 'violet' }));
    const c = make(f);
    c.start();
    await flushAll();
    expect(f.imports).toEqual([imported]);
    expect(f.store.getItem('platform:theme')).toBe(choice);
    c.stop();
  });

  it.each<[string, Record<string, unknown>]>([
    ['a NUL in a part of a later version', { version: 1, from: 'green', later: 'a\u0000b' }],
    ['a NUL in an extra accent field', { version: 1, from: 'green', accent: { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1', later: '\u0000' } }],
    ['an unpaired surrogate in a key', { version: 1, from: 'green', '\ud800': 1 }],
    ['too many bytes', { version: 1, from: 'green', later: 'x'.repeat(65_536) }],
    ['too many levels', { version: 1, from: 'green', later: Array.from({ length: 40 }).reduce(value => [value], 1) }],
  ])('leaves a theme with %s in the browser and imports the rest (#4639)', async (_, theme) => {
    const f = fixture();
    f.store.setItem('platform:theme', JSON.stringify(theme));
    f.store.setItem('platform:lang', 'en');
    f.store.setItem('platform:table:a', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }));
    const c = make(f);
    c.start();
    await flushAll();
    expect(Object.keys(f.imports[0] ?? {})).toEqual(['lang', expect.stringMatching(/^columns:/)]);
    expect(c.state()).toMatchObject({ status: 'ready', failure: null, partialImport: false });
    expect(f.store.getItem('platform:theme')).toBe(JSON.stringify(theme));
  });

  it('still carries a theme whose unread parts the server can store (#4639)', async () => {
    const f = fixture();
    const theme = { version: 1, from: 'green', later: { n: [1, 'é'] } };
    f.store.setItem('platform:theme', JSON.stringify(theme));
    make(f).start();
    await flushAll();
    expect(f.imports[0]).toEqual({ theme });
  });

  it('imports nothing from a first-paint copy alone, whoever it belongs to (#4639)', async () => {
    for (const user of ['u0', 'u1']) {
      const f = fixture();
      f.store.setItem('platform:theme-last', JSON.stringify({ user, theme: 'violet' }));
      const c = make(f);
      c.start();
      await flushAll();
      expect(f.imports).toEqual([{}]);
      c.stop();
    }
  });

  it('first import carries a new four-field table object (with order) and an old three-field one (#556a)', async () => {
    const s = memoryStorage();
    s.setItem('platform:table:new', JSON.stringify({ ...table, order: ['b', 'a'] }));
    s.setItem('platform:table:old', JSON.stringify(table));
    const out = await collectLegacyPreferences(s, 'u1', async raw => `columns:${raw}`);
    expect(out.values['columns:platform:table:new']).toEqual({ sizing: { a: 100 }, visibility: { b: false }, pinning: { left: ['a'], right: [] }, order: ['b', 'a'] });
    expect(out.values['columns:platform:table:old']).toEqual({ sizing: { a: 100 }, visibility: { b: false }, pinning: { left: ['a'], right: [] } });
  });

  it.each([
    ['non-array order', { ...table, order: 'a' }], ['non-string order id', { ...table, order: ['a', 1] }], ['unrelated extra field next to order', { ...table, order: [], extra: 1 }],
  ])('rejects a table object with %s', (_, value) => { expect(strictTablePreferences(value)).toBeNull(); });

  it('preserves corrupt records: unparseable or wrong-typed values are skipped', async () => {
    const s = memoryStorage();
    s.setItem('platform:favorites:u1', '{not json');
    s.setItem('platform:lastScope:u1', '7');
    s.setItem('platform:lang', 'fr');
    const out = await collectLegacyPreferences(s, 'u1', async () => null);
    expect(out).toEqual({ values: {}, failed: false });
    expect(s.getItem('platform:favorites:u1')).toBe('{not json');
  });

  it.each([
    ['array', []], ['missing pinning', { sizing: {}, visibility: {} }], ['string width', { sizing: { a: '1' }, visibility: {}, pinning: { left: [], right: [] } }],
    ['non-boolean visibility', { sizing: {}, visibility: { a: 1 }, pinning: { left: [], right: [] } }], ['non-string pin', { sizing: {}, visibility: {}, pinning: { left: [1], right: [] } }],
  ])('rejects a non-table shape: %s', (_, value) => { expect(strictTablePreferences(value)).toBeNull(); });
});

describe('import limits', () => {
  const server = (n: number) => Array.from({ length: n }, (_, i) => `columns:s${i}`);
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`columns:c${i}`, 1 as JsonValue]));
  it('accepts exactly 200 keys and rejects 201, counting server keys', () => {
    expect(importFits([], many(200))).toBe(true);
    expect(importFits([], many(201))).toBe(false);
    expect(importFits(server(199), many(1))).toBe(true);
    expect(importFits(server(199), many(2))).toBe(false);
  });
  it('rejects an oversized value and an oversized aggregate body, accepts the boundary', () => {
    const exact = 'x'.repeat(65_536 - 2);
    expect(importFits([], { columns: exact })).toBe(true);
    expect(importFits([], { columns: exact + 'x' })).toBe(false);
    const part = 'y'.repeat(60_000);
    expect(importFits([], Object.fromEntries([0, 1, 2, 3].map(i => [`columns:p${i}`, part])))).toBe(true);
    expect(importFits([], Object.fromEntries([0, 1, 2, 3, 4].map(i => [`columns:p${i}`, part])))).toBe(false);
  });
  it('rejects values deeper than 32', () => {
    let deep: JsonValue = 1;
    for (let i = 0; i < 33; i++) deep = [deep];
    expect(importFits([], { columns: deep })).toBe(false);
  });
  it.each([198, 199])('KER-15 reduces oversized imports with %i server keys and preserves all originals', async count => {
    const f = fixture({ server: Object.fromEntries(server(count).map(k => [k, 1])) });
    f.store.setItem('platform:favorites:u1', JSON.stringify(['m']));
    f.store.setItem('platform:lastScope:u1', JSON.stringify('s'));
    f.store.setItem('platform:table:old', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }));
    const originals = Array.from({ length: f.store.length }, (_, i) => { const key = f.store.key(i)!; return [key, f.store.getItem(key)]; });
    const c = make(f);
    c.start();
    await flushAll();
    expect(c.state()).toMatchObject({ status: 'ready', partialImport: true });
    expect(f.imports).toEqual([count === 198 ? { favorites: ['m'], lastScope: 's' } : {}]);
    expect(originals.map(([key]) => [key, f.store.getItem(key!)])).toEqual(originals);
    c.set('columns:s0', 2);
    await flushAll();
    expect(f.server()['columns:s0']).toBe(2);
    c.stop();
    const next = make(f); next.start();
    await flushAll();
    expect(f.imports).toHaveLength(1);
    expect(next.state()).toMatchObject({ status: 'ready', partialImport: false });
    next.stop();
  });
});

it('a reduced import still carries the browser theme (#4639)', async () => {
  const f = fixture({ server: Object.fromEntries(Array.from({ length: 199 }, (_, i) => [`columns:s${i}`, 1])) });
  f.store.setItem('platform:theme', '"green"');
  f.store.setItem('platform:table:old', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }));
  const c = make(f);
  c.start();
  await flushAll();
  expect(f.imports).toEqual([{ theme: 'green' }]);
  c.stop();
});

describe('a held edit and a newer absolute write (#1671)', () => {
  afterEach(() => { vi.useRealTimers(); });
  const ready = async () => {
    const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: { recents: ['old'] } });
    const c = make(f);
    c.start();
    await flushAll();
    expect(c.state().status).toBe('ready');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    c.hold('recents', current => [...(current as string[]), 'held'], 1000);
    expect(c.get('recents')).toEqual(['old', 'held']);
    return { f, c };
  };
  const later = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
  const writes = [
    ['set', (c: ReturnType<typeof make>) => c.set('recents', ['newer']), ['newer']],
    ['remove', (c: ReturnType<typeof make>) => c.remove('recents'), undefined],
  ] as const;

  it.each(writes)('a later %s of the key supersedes the held edit in get and at its expiry', async (_name, act, expected) => {
    const { f, c } = await ready();
    act(c);
    expect(c.get('recents')).toEqual(expected);
    await later(5000);
    expect(c.get('recents')).toEqual(expected);
    expect(f.server().recents).toEqual(expected);
    expect(JSON.stringify(f.patches)).not.toContain('held');
  });

  it('a held edit carried through a stop and start of the same controller is sent once and its timer does not replay it', async () => {
    const { f, c } = await ready();
    c.stop();
    c.start();
    await later(5000);
    expect(c.get('recents')).toEqual(['old', 'held']);
    expect(f.server().recents).toEqual(['old', 'held']);
    expect(f.patches.filter(patch => JSON.stringify(patch).includes('held'))).toHaveLength(1);
  });

  it.each(writes)('a later %s of the key stays authoritative when stop() comes before the expiry', async (_name, act, expected) => {
    const { f, c } = await ready();
    act(c);
    c.stop();
    await later(5000);
    expect(f.server().recents).toEqual(expected);
    expect(JSON.stringify(f.patches)).not.toContain('held');
  });

  it('a held edit of another key and an earlier queued update survive an absolute write', async () => {
    const { f, c } = await ready();
    c.hold('lastScope', () => 'S-held', 1000);
    c.set('recents', ['newer']);
    expect(c.get('lastScope')).toBe('S-held');
    await later(1500);
    expect(f.server().lastScope).toBe('S-held');
    expect(f.server().recents).toEqual(['newer']);
  });
});

describe('intent order during a delayed refresh (C5)', () => {
  it.each(['set', 'remove'] as const)('a later %s supersedes queued and held edits of only its key', async kind => {
    const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: { favorites: ['old'], lastScope: 'old' } });
    const c = make(f);
    c.start();
    await flushAll();
    let release!: () => void;
    f.gate.read = new Promise(resolve => { release = resolve; });
    c.refresh();
    expect(f.calls).toEqual(['read', 'read']);
    try {
      c.update('favorites', current => [...(current as string[] ?? []), 'queued']);
      c.update('lastScope', () => 'other-key');
      c.hold('favorites', current => [...(current as string[] ?? []), 'held'], 60_000);
      if (kind === 'set') c.set('favorites', ['newer']);
      else c.remove('favorites');
      const expected = kind === 'set' ? ['newer'] : undefined;
      expect.soft(c.get('favorites')).toEqual(expected);
      expect(c.get('lastScope')).toBe('other-key');
      await flushAll();
      expect.soft(f.server().favorites).toEqual(expected);
      release();
      await flushAll();
      expect.soft(c.get('favorites')).toEqual(expected);
      expect.soft(f.server().favorites).toEqual(expected);
      expect(f.server().lastScope).toBe('other-key');
    } finally { release(); c.stop(); }
  });

  it.each(['restart', 'replacement'] as const)('keeps a held A2 visit after queued A1 through stop and %s', async mode => {
    const other = { menuId: 'other', url: '/other', at: 1 };
    const a1 = { menuId: 'A', url: '/a?value=1', at: 2 };
    const a2 = { menuId: 'A', url: '/a?value=2', at: 3 };
    const visit = (entry: typeof a1) => (current: JsonValue | undefined): JsonValue => [entry, ...(current as (typeof a1)[] ?? []).filter(row => row.menuId !== entry.menuId)];
    const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: { recents: [other] } });
    const c = make(f);
    let active = c;
    c.start();
    await flushAll();
    let release!: () => void;
    f.gate.read = new Promise(resolve => { release = resolve; });
    c.refresh();
    expect(f.calls).toEqual(['read', 'read']);
    try {
      c.update('recents', visit(a1));
      c.hold('recents', visit(a2), 60_000);
      expect(c.get('recents')).toEqual([a2, other]);
      c.stop();
      expect.soft(c.get('recents')).toEqual([a2, other]);
      active = mode === 'restart' ? c : make(f);
      active.start();
      release();
      await flushAll();
      await flushAll();
      expect(active.state().status).toBe('ready');
      expect.soft(active.get('recents')).toEqual([a2, other]);
      expect.soft(f.server().recents).toEqual([a2, other]);
    } finally { release(); active.stop(); }
  });
});


it('V1: a return after queueing and before dispatch guards the table edit', async () => {
  const hash = `columns:h1_${await fakeSha('raw')}`;
  const f = fixture({ importedAt: '2026-10-01T00:00:00Z', server: { [hash]: { width: 100 } } });
  const c = make(f);
  c.start();
  await flushAll();
  let release!: () => void;
  f.gate.read = new Promise(resolve => { release = resolve; });
  try {
    const unsubscribe = c.subscribe(() => {
      if ((c.get(hash) as { width: number }).width !== 180) return;
      unsubscribe();
      queueMicrotask(c.refresh);
    });
    c.updateTable?.('raw', value => ({ ...value as object, width: 180 }));
    await flushAll();
    expect(c.get(hash)).toEqual({ width: 180 });
    expect(f.calls).toEqual(['read', 'read']);
    expect(f.patches).toEqual([]);
    release();
    await flushAll();
    expect(f.server()[hash]).toEqual({ width: 180 });
    expect(f.patches).toHaveLength(1);
  } finally {
    release();
    c.stop();
  }
});

describe('#4932 preference scheduling', () => {
  const importedAt = '2026-10-01T00:00:00Z';
  const resize = (value: JsonValue | undefined) => ({ ...value as object, width: 180 });

  it.each(['stored', 'replacement', 'later edit', 'changed', 'refused'] as const)('reconciles a failed table attempt on the next good read (%s)', async outcome => {
    const hash = `columns:h1_${await fakeSha('raw')}`;
    const f = fixture({ importedAt, server: { [hash]: { width: 100 } } });
    const c = make(f);
    c.start();
    await flushAll();
    const save = f.adapter.patchPreferences;
    const patch = vi.spyOn(f.adapter, 'patchPreferences').mockImplementationOnce(async body => {
      if (outcome !== 'refused') await save(body);
      return bad();
    });
    await c.updateTable?.('raw', resize);
    await flushAll();
    expectTableEditsReported(c, hash);
    expect(c.state().failure).toBe('write');
    if (outcome === 'changed') await save({ set: { [hash]: { width: 180, hidden: ['b'] } } });
    const next = outcome === 'replacement' ? make(f) : c;
    if (next !== c) {
      c.stop();
      next.start();
    } else if (outcome === 'later edit') {
      await next.updateTable?.('raw', value => ({ ...value as object, hidden: ['b'] }));
    } else next.retry();
    await flushAll();
    expectTableEditsReported(next, hash);
    const expected = outcome === 'changed' || outcome === 'later edit' ? { width: 180, hidden: ['b'] } : { width: 180 };
    expect(next.get(hash)).toEqual(expected);
    expect(f.server()[hash]).toEqual(expected);
    expect(patch.mock.calls.map(([body]) => body)).toEqual([
      { set: { [hash]: { width: 180 } } },
      ...((outcome === 'changed' || outcome === 'refused' || outcome === 'later edit') ? [{ set: { [hash]: expected } }] : []),
    ]);
    expect(next.state().failure).toBeNull();
    expect(next.untold()).toBe(false);
    next.stop();
  });

  it('S1 and S6: sends a queued setting before a remembered return whose read fails', async () => {
    const f = fixture({ importedAt });
    const c = make(f);
    c.start();
    await flushAll();

    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const patch = f.adapter.patchPreferences;
    vi.spyOn(f.adapter, 'patchPreferences').mockImplementationOnce(async body => {
      await gate;
      return patch(body);
    });
    vi.spyOn(f.adapter, 'readPreferences').mockImplementationOnce(async () => {
      f.calls.push('read');
      return bad();
    });
    c.set('lang', 'ko');
    await flushAll();
    c.refresh();
    c.set('theme', { mode: 'dark' });
    finish();
    await flushAll();

    expect(f.calls).toEqual(['read', 'patch', 'patch', 'read']);
    expect(f.patches).toEqual([{ set: { lang: 'ko' } }, { set: { theme: { mode: 'dark' } } }]);
    expect(f.server()).toEqual({ lang: 'ko', theme: { mode: 'dark' } });
    expectTableEditsReported(c, (await c.tableKey('raw'))!);
    c.stop();
  });

  it('S1 and S3: an ordinary PATCH overtakes a return GET and the table uses the next GET', async () => {
    const hash = `columns:h1_${await fakeSha('raw')}`;
    const f = fixture({ importedAt, server: { [hash]: { width: 100 } } });
    const c = make(f);
    c.start();
    await flushAll();

    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.spyOn(f.adapter, 'readPreferences').mockImplementationOnce(async () => {
      f.calls.push('read');
      const values = f.server();
      await gate;
      return ok({ values, importedAt });
    });
    c.refresh();
    await c.updateTable?.('raw', resize);
    c.set('lang', 'ko');
    await flushAll();
    expect(f.calls).toEqual(['read', 'read', 'patch']);
    expect(f.patches).toEqual([{ set: { lang: 'ko' } }]);

    await f.adapter.patchPreferences({ set: { [hash]: { width: 100, hidden: ['b'] } } });
    finish();
    await flushAll();
    expect(f.calls).toEqual(['read', 'read', 'patch', 'patch', 'read', 'patch']);
    expect(f.patches).toEqual([
      { set: { lang: 'ko' } },
      { set: { [hash]: { width: 100, hidden: ['b'] } } },
      { set: { [hash]: { width: 180, hidden: ['b'] } } },
    ]);
    expect(f.server()).toEqual({ lang: 'ko', [hash]: { width: 180, hidden: ['b'] } });
    expectTableEditsReported(c, hash);
    c.stop();
  });

  it.each(['retry', 'ordinary edit', 'table edit'] as const)('S2, S5 and S7: a table save leaves a failed favorite waiting for %s', async trigger => {
    const hash = `columns:h1_${await fakeSha('raw')}`;
    const f = fixture({ importedAt, server: { favorites: ['old'], [hash]: { width: 100 } } });
    const c = make(f);
    const b = createPreferenceController({ adapter: testAdapter({
      session: f.adapter.session, readPreferences: f.adapter.readPreferences, patchPreferences: f.adapter.patchPreferences,
    }), userId: 'u1', sha256: fakeSha, storage: () => f.store });
    c.start();
    b.start();
    await flushAll();

    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const refused: unknown[] = [];
    vi.spyOn(f.adapter, 'patchPreferences').mockImplementationOnce(async body => {
      refused.push(body);
      await gate;
      return bad();
    });
    c.update('favorites', () => ['old', 'a']);
    await flushAll();
    b.update('favorites', () => ['old', 'b']);
    await flushAll();
    c.refresh();
    await c.updateTable?.('raw', resize);
    finish();
    await flushAll();

    expect(refused).toEqual([{ set: { favorites: ['old', 'a'] } }]);
    const saved = [{ set: { favorites: ['old', 'b'] } }, { set: { [hash]: { width: 180 } } }];
    expect(f.patches).toEqual(saved);
    expect(f.server()).toEqual({ favorites: ['old', 'b'], [hash]: { width: 180 } });
    expect(c.state().failure).toBe('write');
    expect(c.untold()).toBe(true);
    expectTableEditsReported(c, hash);
    await flushAll();
    expect(f.patches).toEqual(saved);

    const extra = trigger === 'ordinary edit' ? { theme: { mode: 'dark' } }
      : trigger === 'table edit' ? { [hash]: { width: 200 } } : {};
    if (trigger === 'retry') c.retry();
    else if (trigger === 'ordinary edit') c.set('theme', { mode: 'dark' });
    else await c.updateTable?.('raw', () => ({ width: 200 }));
    await flushAll();
    expect(f.patches).toEqual([...saved, { set: { favorites: ['old', 'a'], ...extra } }]);
    expect(f.server()).toEqual({ favorites: ['old', 'a'], [hash]: { width: 180 }, ...extra });
    expect(c.state().failure).toBeNull();
    expect(c.untold()).toBe(false);
    expectTableEditsReported(c, hash);
    b.stop();
    c.stop();
  });

  it.each(['success', 'failure'] as const)('S3 and S4: the first resize after a failed clean return starts one read (%s)', async outcome => {
    const hash = `columns:h1_${await fakeSha('raw')}`;
    const initial = { [hash]: { width: 100, hidden: ['b'] } };
    const f = fixture({ importedAt, server: initial });
    const c = make(f);
    c.start();
    await flushAll();
    const read = vi.spyOn(f.adapter, 'readPreferences').mockResolvedValueOnce(bad());
    c.refresh();
    await flushAll();
    expect(c.state().failure).toBeNull();
    if (outcome === 'failure') read.mockResolvedValueOnce(bad());
    await c.updateTable?.('raw', resize);
    await flushAll();
    await flushAll();

    expect(read).toHaveBeenCalledTimes(2);
    expect(c.get(hash)).toEqual({ width: 180, hidden: ['b'] });
    const updated = { [hash]: { width: 180, hidden: ['b'] } };
    expect(f.patches).toEqual(outcome === 'success' ? [{ set: updated }] : []);
    expect(f.server()).toEqual(outcome === 'success' ? updated : initial);
    expect(c.state().failure).toBe(outcome === 'success' ? null : 'write');
    expect(c.untold()).toBe(outcome === 'failure');
    expectTableEditsReported(c, hash);
    c.stop();
  });
});
