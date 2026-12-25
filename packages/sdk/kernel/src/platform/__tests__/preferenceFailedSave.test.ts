import { describe, expect, it } from 'vitest';
import type { JsonValue } from '@ap/contracts';
import { memoryStorage, testAdapter, testSession } from '../../testing';
import { createPreferenceController } from '../preferenceController';

/** What a failed save leaves behind, per setting (#4783): the messages say this and nothing else. */
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1' } });

function account(values: Record<string, JsonValue>) {
  const control = { values, fails: null as 'refused' | 'lost connection' | null, patches: [] as (Readonly<Record<string, JsonValue>> | undefined)[] };
  const answer = (ok: boolean) => ({ outcome: ok ? 'ok' as const : 'error' as const, data: ok ? { values: { ...control.values }, importedAt: '2026-11-01T00:00:00Z' } : null, assessments: [], trust: null, correlationId: 'c' });
  /** A page load has its own adapter, so nothing in memory is left from the page before. */
  const load = async () => {
    const adapter = testAdapter({
      session: () => session,
      readPreferences: async () => answer(true),
      patchPreferences: async patch => {
        control.patches.push(patch.set);
        if (control.fails === 'lost connection') throw new TypeError('Failed to fetch');
        if (control.fails) return answer(false);
        control.values = { ...control.values, ...patch.set };
        return answer(true);
      },
    });
    const mount = async () => { const c = createPreferenceController({ adapter, userId: 'u1', storage: () => memoryStorage() }); c.start(); await settle(); return c; };
    return { mount, first: await mount() };
  };
  return { control, load };
}

describe.each(['refused', 'lost connection'] as const)('after a save that was %s', how => {
  describe.each([['lang', 'ko', 'en'], ['motion', 'follow', 'reduce']])('%s', (key, before, chosen) => {
    it('stays shown and unsaved, is sent again with the next change or retry but not by itself, and a reload brings the saved value', async () => {
      const f = account({ [key]: before });
      const { first } = await f.load();
      f.control.fails = how;
      first.set(key, chosen);
      await settle();
      expect([first.get(key), first.confirmed(key), first.state().failure]).toEqual([chosen, before, 'write']);
      expect(f.control.patches).toEqual([{ [key]: chosen }]);
      expect((await f.load()).first.get(key)).toBe(before);
      first.set('lastScope', 's1');
      await settle();
      expect(f.control.patches.at(-1)).toEqual({ [key]: chosen, lastScope: 's1' });
      f.control.fails = null;
      first.retry();
      await settle();
      expect([f.control.values[key], first.state().failure]).toEqual([chosen, null]);
    });

    it('goes on to the next controller of the same page', async () => {
      const f = account({ [key]: before });
      const { first, mount } = await f.load();
      f.control.fails = how;
      first.set(key, chosen);
      await settle();
      first.stop();
      await settle();
      f.control.fails = null;
      expect((await mount()).get(key)).toBe(chosen);
      expect(f.control.values[key]).toBe(chosen);
    });
  });

  it('theme: the saved one is back at once, nothing is sent again, and a remount or a reload brings the saved one too', async () => {
    const f = account({ theme: 'green' });
    const { first, mount } = await f.load();
    f.control.fails = how;
    first.set('theme', 'violet', { revertOnFailure: true });
    await settle();
    expect([first.get('theme'), first.state().failure, first.state().reverted]).toEqual(['green', null, 1]);
    f.control.fails = null;
    first.retry();
    first.set('lastScope', 's1');
    await settle();
    expect(f.control.patches).toEqual([{ theme: 'violet' }, { lastScope: 's1' }]);
    first.stop();
    expect((await mount()).get('theme')).toBe('green');
    expect((await f.load()).first.get('theme')).toBe('green');
  });
});
