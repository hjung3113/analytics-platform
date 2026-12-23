import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PreferencesSnapshot } from '@ap/contracts';
import { memoryStorage, testAdapter, testSession } from '../../testing';
import { createPreferenceController } from '../preferenceController';

const ok = (data: PreferencesSnapshot) => ({ outcome: 'ok' as const, data, assessments: [], trust: null, correlationId: 'c' });
const refused = () => ({ outcome: 'error' as const, data: null, assessments: [], trust: null, correlationId: 'c' });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
type Patch = { set?: Readonly<Record<string, JsonValue>>; remove?: readonly string[] };
const REVERT = { revertOnFailure: true } as const;

/** A server from before the `theme` key: it refuses a whole patch that names the key, and stores every other one. */
function oldServer(server: Record<string, JsonValue> = {}) {
  let values = { ...server };
  const patches: Patch[] = [];
  const refuses = vi.fn((patch: Patch) => 'theme' in (patch.set ?? {}));
  const gates: Promise<void>[] = [];
  const session = { id: 'u1' };
  const adapter = testAdapter({
    session: () => testSession(['platform:view'], { user: { id: session.id, name: session.id } }),
    readPreferences: async () => ok({ values, importedAt: '2026-10-29T00:00:00Z' }),
    patchPreferences: async patch => {
      patches.push(patch);
      await gates.shift();
      if (refuses(patch)) return refused();
      values = { ...values, ...(patch.set ?? {}) };
      return ok({ values, importedAt: '2026-10-29T00:00:00Z' });
    },
  });
  const controller = () => createPreferenceController({ adapter, userId: 'u1', storage: () => memoryStorage() });
  /** Holds the next patch until the returned function is called. */
  const hold = () => { let release!: () => void; gates.push(new Promise(resolve => { release = resolve; })); return release; };
  return { adapter, controller, patches, refuses, hold, session, server: () => values };
}
async function ready(f: ReturnType<typeof oldServer>) {
  const c = f.controller();
  c.start();
  await settle();
  expect(c.state().status).toBe('ready');
  return c;
}

describe('a write that goes back when its save fails (#4639)', () => {
  it('shows the previous value again and leaves nothing that blocks the writes after it', async () => {
    const f = oldServer({ theme: 'blue', favorites: ['a'] });
    const c = await ready(f);
    c.set('theme', 'violet', REVERT);
    expect(c.get('theme')).toBe('violet');
    await settle();
    expect(c.get('theme')).toBe('blue');
    expect(c.state()).toMatchObject({ status: 'ready', failure: null, reverted: 1 });
    c.set('favorites', ['a', 'b']);
    await settle();
    c.set('lang', 'en');
    await settle();
    expect(f.server()).toEqual({ theme: 'blue', favorites: ['a', 'b'], lang: 'en' });
    expect(f.patches).toEqual([{ set: { theme: 'violet' } }, { set: { favorites: ['a', 'b'] } }, { set: { lang: 'en' } }]);
  });

  it('works for any key and returns to no value when there was none', async () => {
    const f = oldServer();
    f.refuses.mockReturnValueOnce(true);
    const c = await ready(f);
    c.set('lang', 'en', REVERT);
    await settle();
    expect(c.get('lang')).toBeUndefined();
    expect(c.state()).toMatchObject({ failure: null, reverted: 1 });
  });

  it('saves the other keys of a batch the server refused because of this one', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const release = f.hold();
    c.set('lastScope', 's1');
    c.set('theme', 'violet', REVERT);
    c.set('lang', 'en');
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { lastScope: 's1' } }, { set: { theme: 'violet', lang: 'en' } }, { set: { lang: 'en' } }]);
    expect(f.server()).toEqual({ theme: 'blue', lastScope: 's1', lang: 'en' });
    expect(c.get('theme')).toBe('blue');
    expect(c.state()).toMatchObject({ failure: null, reverted: 1 });
  });

  it('keeps showing a newer choice made while the first save ran, and reports only the one the person still saw', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'violet', REVERT);
    await settle();
    c.set('theme', 'green', REVERT);
    const seen: unknown[] = [];
    c.subscribe(() => seen.push(c.get('theme')));
    f.refuses.mockReturnValueOnce(true).mockReturnValueOnce(false);
    release();
    await settle();
    expect(seen).not.toContain('blue');
    expect(seen).not.toContain('violet');
    expect(c.get('theme')).toBe('green');
    expect(f.patches).toEqual([{ set: { theme: 'violet' } }, { set: { theme: 'green' } }]);
    expect(f.server().theme).toBe('green');
    expect(c.state()).toMatchObject({ failure: null, reverted: 0 });
  });

  it('goes back after a lost connection too, while an ordinary write of the same batch waits for its retry', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const online = f.adapter.patchPreferences;
    const offline = vi.fn(async () => { throw new Error('offline'); });
    f.adapter.patchPreferences = offline;
    c.set('lastScope', 's1');
    c.set('theme', 'violet', REVERT);
    await settle();
    expect(c.get('theme')).toBe('blue');
    expect(c.get('lastScope')).toBe('s1');
    expect(c.state()).toMatchObject({ failure: 'write', reverted: 1 });
    // The first save, the two together, then the ordinary one without the reverted one; no loop.
    expect(offline).toHaveBeenCalledTimes(3);
    f.adapter.patchPreferences = online;
    c.retry();
    await settle();
    expect(f.server()).toEqual({ theme: 'blue', lastScope: 's1' });
    expect(c.state().failure).toBeNull();
  });

  it('a write without the option still waits for its retry', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    c.set('theme', 'violet');
    await settle();
    expect(c.get('theme')).toBe('violet');
    expect(c.state()).toMatchObject({ failure: 'write', reverted: 0 });
  });

  it('tells the controller that runs now when the one that sent it is gone', async () => {
    const f = oldServer({ theme: 'blue' });
    const first = await ready(f);
    const release = f.hold();
    first.set('theme', 'violet', REVERT);
    first.set('lang', 'en');
    await Promise.resolve();
    first.stop();
    const next = f.controller();
    next.start();
    let shown: unknown;
    next.subscribe(() => { shown = next.get('theme'); });
    release();
    await settle();
    expect(next.get('theme')).toBe('blue');
    expect(shown).toBe('blue');
    expect(f.server()).toEqual({ theme: 'blue', lang: 'en' });
    // A later controller finds no refused value waiting.
    next.stop();
    const last = f.controller();
    last.start();
    await settle();
    expect(last.get('theme')).toBe('blue');
  });

  it('drops a value whose detached save failed after the controller stopped', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const release = f.hold();
    c.set('lastScope', 's1');
    c.set('theme', 'violet', REVERT);
    c.set('lang', 'en');
    c.stop();
    release();
    await settle();
    const next = await ready(f);
    await settle();
    expect(next.get('theme')).toBe('blue');
    expect(f.server()).toEqual({ theme: 'blue', lastScope: 's1', lang: 'en' });
  });

  it('keeps a value that was never sent because the session had moved to another account', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(false);
    const c = await ready(f);
    const release = f.hold();
    c.set('lastScope', 's1');
    await settle();
    c.set('theme', 'violet', REVERT);
    c.stop();
    f.session.id = 'u2';
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { lastScope: 's1' } }]);
    f.session.id = 'u1';
    await ready(f);
    await settle();
    expect(f.server().theme).toBe('violet');
  });
});
