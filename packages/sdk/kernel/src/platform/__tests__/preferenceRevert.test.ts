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

describe('one running controller per account (#4639)', () => {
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

  it('applies an edit that waited across a stop to the value that was saved', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockReturnValue(false);
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    c.update('theme', current => `${String(current)}+`);
    c.stop();
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { theme: 'green' } }, { set: { theme: 'green+' } }]);
  });

  it.each(['refused', 'saved'])('hands an edit that waits to the next controller, which applies it once to a %s value', async answer => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockImplementation(patch => answer === 'refused' && patch.set?.theme === 'green');
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    c.update('theme', current => `${String(current)}+`);
    c.stop();
    const next = f.controller();
    next.start();
    release();
    await settle();
    const left = answer === 'refused' ? 'blue+' : 'green+';
    expect(f.patches).toEqual([{ set: { theme: 'green' } }, { set: { theme: left } }]);
    expect(next.get('theme')).toBe(left);
  });

  it('applies it too when the same controller starts again before the answer', async () => {
    const f = oldServer({ theme: 'blue' });
    f.refuses.mockImplementation(patch => patch.set?.theme === 'green');
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    c.update('theme', current => `${String(current)}+`);
    c.stop();
    c.start();
    await settle();
    expect(f.patches).toEqual([{ set: { theme: 'green' } }]);
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { theme: 'green' } }, { set: { theme: 'blue+' } }]);
    expect(c.get('theme')).toBe('blue+');
  });

  const append = (item: string) => (current: JsonValue | undefined) => [...(Array.isArray(current) ? current : []), item];

  it('keeps an edit on the newer choice of a second controller when an older save of the key settles between controllers', async () => {
    const f = oldServer({ favorites: ['confirmed'] });
    const a = await ready(f);
    const release = f.hold();
    a.set('lang', 'en');
    await settle();
    a.set('favorites', ['superseded'], REVERT);
    a.stop();
    const b = f.controller();
    b.start();
    b.set('favorites', ['chosen'], REVERT);
    b.update('favorites', append('added'));
    b.stop();
    release();
    await settle();
    const c = await ready(f);
    await settle();
    expect(f.patches).toEqual([{ set: { lang: 'en' } }, { set: { favorites: ['chosen'] } }, { set: { favorites: ['chosen', 'added'] } }]);
    expect(c.get('favorites')).toEqual(['chosen', 'added']);
  });

  it('keeps an edit on the newer choice when the same controller starts again while an older save of the key is in flight', async () => {
    const f = oldServer({ favorites: ['confirmed'] });
    const c = await ready(f);
    const release = f.hold();
    c.set('favorites', ['ordinary']);
    await settle();
    c.set('favorites', ['chosen'], REVERT);
    c.update('favorites', append('added'));
    c.stop();
    c.start();
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { favorites: ['ordinary'] } }, { set: { favorites: ['chosen'] } }, { set: { favorites: ['chosen', 'added'] } }]);
    expect(c.get('favorites')).toEqual(['chosen', 'added']);
  });

  it.each(['started again', 'left stopped'])('applies two waiting edits of one key in order, with the controller %s', async how => {
    const f = oldServer({ favorites: ['confirmed'] });
    const c = await ready(f);
    const release = f.hold();
    c.set('favorites', ['chosen'], REVERT);
    await settle();
    c.update('favorites', append('first'));
    c.update('favorites', append('second'));
    c.stop();
    if (how === 'started again') c.start();
    release();
    await settle();
    expect(f.patches[0]).toEqual({ set: { favorites: ['chosen'] } });
    expect(f.server()).toEqual({ favorites: ['chosen', 'first', 'second'] });
    expect((how === 'started again' ? c : await ready(f)).get('favorites')).toEqual(['chosen', 'first', 'second']);
  });

  it('does not let an edit that waits hold back a held edit of another key at the stop', async () => {
    const f = oldServer({ theme: 'blue', favorites: ['a'] });
    const c = await ready(f);
    c.set('theme', 'green', REVERT);
    c.update('theme', current => current ?? null);
    c.hold('favorites', current => [...(current as string[]), 'b'], 60_000);
    c.stop();
    await settle();
    expect(f.server().favorites).toEqual(['a', 'b']);
  });

  it('leaves edits of other keys to the next controller when a save settles without one', async () => {
    const f = oldServer({ theme: 'blue', favorites: ['a'] });
    const c = await ready(f);
    const release = f.hold();
    c.set('theme', 'green', REVERT);
    await settle();
    c.stop();
    c.update('favorites', current => [...(current as string[]), 'b']);
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { theme: 'green' } }]);
    await ready(f);
    await settle();
    expect(f.server()).toEqual({ theme: 'blue', favorites: ['a', 'b'] });
  });

  it.each(['one controller', 'a stop and start'])('keeps the first import under a relative edit, with %s', async how => {
    let values: Record<string, JsonValue> = {};
    let importedAt: string | null = null;
    let answer!: () => void;
    const gate = new Promise<void>(resolve => { answer = resolve; });
    const adapter = testAdapter({
      session: () => testSession(['platform:view'], { user: { id: 'u1', name: 'u1' } }),
      readPreferences: async () => ok({ values, importedAt }),
      importPreferences: async body => {
        if (importedAt === null) { values = { ...body.values, ...values }; importedAt = '2026-10-29T00:00:00Z'; }
        const committed = ok({ values, importedAt });
        await gate;
        return committed;
      },
      patchPreferences: async patch => { values = { ...values, ...patch.set }; return ok({ values, importedAt }); },
    });
    const store = memoryStorage();
    store.setItem('platform:favorites:u1', JSON.stringify(['imported']));
    const make = () => createPreferenceController({ adapter, userId: 'u1', storage: () => store });
    const first = make();
    first.start();
    await settle();
    first.update('favorites', current => [...(Array.isArray(current) ? current : []), 'new']);
    let last = first;
    if (how !== 'one controller') { first.stop(); last = make(); last.start(); await settle(); }
    answer();
    await settle();
    expect(values.favorites).toEqual(['imported', 'new']);
    expect(last.get('favorites')).toEqual(['imported', 'new']);
  });

  it('reads again only after a failed ordinary write was saved', async () => {
    const f = oldServer({ lang: 'ko' });
    const read = vi.spyOn(f.adapter, 'readPreferences');
    const c = await ready(f);
    f.refuses.mockReturnValueOnce(true);
    c.set('motion', 'reduce');
    await settle();
    expect(c.state().failure).toBe('write');
    c.refresh();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    c.retry();
    await settle();
    c.refresh();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(f.patches).toEqual([{ set: { motion: 'reduce' } }, { set: { motion: 'reduce' } }]);
  });

  it('does not send a refused ordinary write again when the theme beside it was replaced before it went out', async () => {
    const f = oldServer({ theme: 'blue' });
    const a = await ready(f);
    const release = f.hold();
    a.set('lang', 'en');
    await settle();
    a.set('theme', 'green', REVERT);
    a.set('motion', 'reduce');
    a.stop();
    const b = f.controller();
    b.start();
    b.set('theme', 'violet');
    b.stop();
    f.refuses.mockImplementation(patch => patch.set?.motion !== undefined);
    release();
    await settle();
    expect(f.patches).toEqual([{ set: { lang: 'en' } }, { set: { motion: 'reduce' } }]);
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
