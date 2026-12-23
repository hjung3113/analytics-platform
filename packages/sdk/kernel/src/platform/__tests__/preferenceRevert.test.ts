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

describe('one account model for every controller (#4639)', () => {
  it.each(['update', 'hold'] as const)('applies an %s made over an unconfirmed value to the confirmed one after a refusal', async kind => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockImplementation(patch => patch.set?.theme === 'green');
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    const seen: unknown[] = [];
    const apply = (current: JsonValue | undefined) => { seen.push(current); return `${String(current)}+`; };
    if (kind === 'update') c.update('theme', apply); else c.hold('theme', apply, 0);
    c.set('lang', 'en');
    await settle();
    expect(c.get('theme')).toBe('green+');
    release();
    await settle();
    expect(c.get('theme')).toBe('blue+');
    expect(f.server()).toEqual({ theme: 'blue+', lang: 'en' });
    c.set('motion', 'reduce');
    await settle();
    expect(f.server()).toEqual({ theme: 'blue+', lang: 'en', motion: 'reduce' });
    expect(f.patches.filter(patch => patch.set?.theme === 'green')).toHaveLength(1);
    expect(c.state()).toMatchObject({ failure: null, reverted: 1 });
  });

  it('applies a relative edit to the saved value when the save succeeds', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(false);
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    c.update('theme', current => `${String(current)}+`);
    expect(f.patches).toHaveLength(1);
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { theme: 'green' } }, { set: { theme: 'green+' } }]);
    expect(c.get('theme')).toBe('green+');
  });

  it.each(['update', 'hold'] as const)('keeps an %s relative when the controller stops before the answer', async kind => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockImplementation(patch => patch.set?.theme === 'green');
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    const apply = (current: JsonValue | undefined) => `${String(current)}+`;
    if (kind === 'update') c.update('theme', apply); else c.hold('theme', apply, 60_000);
    c.stop();
    release();
    await settle();
    // Nobody mounted again: the edit is applied and saved for the account anyway.
    expect(f.server()).toEqual({ theme: 'blue+' });
    expect((await ready(f)).get('theme')).toBe('blue+');
  });

  it('tells the other live controller when a value goes back, without counting it there', async () => {
    const f = oldServer({ theme: 'blue' });
    const a = await ready(f);
    const b = await ready(f);
    a.set('theme', 'green', REVERT);
    expect(b.get('theme')).toBe('green');
    const seen: unknown[] = [];
    b.subscribe(() => seen.push(b.get('theme')));
    await settle();
    expect(seen).toEqual(['blue']);
    expect([a.state().reverted, b.state().reverted]).toEqual([1, 0]);
  });

  it('goes back to what another live controller of the account saved since', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockImplementation(patch => patch.set?.theme === 'green');
    const a = await ready(f);
    const b = await ready(f);
    b.set('theme', 'violet');
    await settle();
    expect(a.get('theme')).toBe('violet');
    a.set('theme', 'green', REVERT);
    await settle();
    expect([a.get('theme'), b.get('theme'), f.server().theme]).toEqual(['violet', 'violet', 'violet']);
    expect([a.state().reverted, b.state().reverted]).toEqual([1, 0]);
    // The first owner leaves late; the other one still hears every answer.
    a.stop();
    b.set('theme', 'green', REVERT);
    await settle();
    expect(b.get('theme')).toBe('violet');
    expect(b.state().reverted).toBe(1);
  });

  it('keeps the older controller informed when the newer one leaves', async () => {
    const f = oldServer({ theme: 'blue' });
    const a = await ready(f);
    const b = await ready(f);
    const release = f.hold();
    b.set('lang', 'en');
    b.stop();
    const heard = vi.fn();
    a.subscribe(heard);
    release();
    await settle();
    expect(a.get('lang')).toBe('en');
    expect(heard).toHaveBeenCalled();
    a.set('theme', 'violet', REVERT);
    await settle();
    expect([a.get('theme'), a.state().reverted]).toEqual(['blue', 1]);
  });

  it('does not let an older read of one controller replace a newer save of another', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(false);
    const a = await ready(f);
    const read = f.adapter.readPreferences;
    let answer!: () => void;
    const gate = new Promise<void>(resolve => { answer = resolve; });
    f.adapter.readPreferences = async signal => { const old = await read(signal); await gate; return old; };
    const b = f.controller();
    b.start();
    await settle();
    a.set('theme', 'violet');
    await settle();
    answer();
    await settle();
    expect([a.get('theme'), b.get('theme')]).toEqual(['violet', 'violet']);
  });

  it('sends the other keys of a refused batch again when no controller is left', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const release = f.hold();
    c.set('lang', 'en');
    c.set('theme', 'green', REVERT);
    c.set('motion', 'reduce');
    c.stop();
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { lang: 'en' } }, { set: { theme: 'green', motion: 'reduce' } }, { set: { motion: 'reduce' } }]);
    expect(f.server()).toEqual({ theme: 'blue', lang: 'en', motion: 'reduce' });
  });

  it.each(['in flight', 'waiting'])('sends them again once only when that is refused too, for a batch %s at the stop', async when => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(true);
    const c = await ready(f);
    const release = f.hold();
    const answer = when === 'in flight' ? f.hold() : () => {};
    f.refuses.mockReturnValueOnce(false);
    c.set('lang', 'en');
    c.set('theme', 'green', REVERT);
    c.set('motion', 'reduce');
    if (when === 'in flight') { release(); await settle(); }
    c.stop();
    release();
    answer();
    await settle();
    expect(f.patches.filter(patch => patch.set?.motion === 'reduce')).toHaveLength(2);
    // It still waits for the next controller.
    f.refuses.mockReturnValue(false);
    await ready(f);
    await settle();
    expect(f.server().motion).toBe('reduce');
  });

  it('sends nothing again once the session belongs to someone else', async () => {
    const f = oldServer({ theme: 'blue' });
    const c = await ready(f);
    const release = f.hold();
    c.set('lang', 'en');
    c.set('theme', 'green', REVERT);
    c.set('motion', 'reduce');
    const second = f.hold();
    c.stop();
    release();
    await settle();
    f.session.id = 'u2';
    second();
    await settle();
    expect(f.patches).toHaveLength(2);
  });

  it('tells the confirmed value apart from the one still being saved', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(false);
    const c = f.controller();
    expect(c.confirmed('theme')).toBeUndefined();
    c.start();
    await settle();
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    expect([c.get('theme'), c.confirmed('theme')]).toEqual(['green', 'blue']);
    release();
    await settle();
    expect(c.confirmed('theme')).toBe('green');
  });
});
