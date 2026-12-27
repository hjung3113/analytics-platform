import { useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type JsonValue, type Text } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import { useHostPlatform, useToastList, useToldPreferenceFailures, type ToldPreferenceFailures } from '../../host';
import { textFor, useI18n } from '../../i18n';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { usePreferenceController, usePreferenceState } from '../preferenceContext';

const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', primary: true, group: groupId('g'), path: '/', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }] });
const settle = (act_: () => void = () => {}) => act(async () => { act_(); for (let i = 0; i < 8; i++) await new Promise(done => setTimeout(done, 0)); });
const REVERT = { revertOnFailure: true } as const;
const LABEL: Record<string, Text> = { lang: { ko: '언어', en: 'Language' }, motion: { ko: '움직임', en: 'Motion' }, theme: { ko: '화면 테마', en: 'Theme' } };

let raised: string[], ids: Set<number>, shown: string[], shownToasts: ReturnType<typeof useToastList>, dismissToast: ReturnType<typeof useHostPlatform>['dismissToast'], preferences: NonNullable<ReturnType<typeof usePreferenceController>>, told: ToldPreferenceFailures;
function Probe() {
  const toasts = useToastList();
  shownToasts = toasts;
  shown = toasts.map(toast => toast.text);
  for (const toast of toasts) if (!ids.has(toast.id)) { ids.add(toast.id); raised.push(toast.text); }
  dismissToast = useHostPlatform().dismissToast;
  preferences = usePreferenceController()!;
  told = useToldPreferenceFailures()!;
  return <p data-testid="lang">{useI18n().lang}</p>;
}
/** An item that tells the failure of `value` as long as the value is not the saved one. */
function Teller({ name, value }: { name: string; value: JsonValue }) {
  const { failure, reverted = 0 } = usePreferenceState(usePreferenceController());
  const notes = useToldPreferenceFailures(), failed = failure !== null || reverted > 0;
  useEffect(() => {
    if (!failed) return undefined;
    notes!.tell(name, value, LABEL[name] ?? { ko: name, en: name });
    return () => { notes!.clear(name); };
  }, [notes, name, value, failed]);
  return null;
}
async function open(values: Record<string, JsonValue> = {}) {
  const control = { values, refuse: false, userId: 'u1', gate: null as Promise<void> | null, patches: [] as (Readonly<Record<string, JsonValue>> | undefined)[] };
  let session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1' } });
  const answer = (ok: boolean) => ({ outcome: ok ? 'ok' as const : 'error' as const, data: ok ? { values: { ...control.values }, importedAt: '2026-11-01T00:00:00Z' } : null, assessments: [], trust: null, correlationId: 'c' });
  const adapter = testAdapter({
    session: () => session,
    readPreferences: async () => answer(true),
    patchPreferences: async ({ set }) => { control.patches.push(set); await control.gate; if (control.refuse) return answer(false); control.values = { ...control.values, ...set }; return answer(true); },
  });
  const ui = (tellers: Record<string, JsonValue>) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter} serverPreferences>
    <Probe />{Object.entries(tellers).map(([name, value]) => <Teller key={name} name={name} value={value} />)}
  </PlatformProvider></I18nProvider>;
  const view = render(ui({}));
  await settle();
  control.refuse = true;
  return {
    control,
    tell: (tellers: Record<string, JsonValue>) => settle(() => { view.rerender(ui(tellers)); }),
    switchUser: (id: string) => settle(() => { session = testSession(['platform:view'], { user: { id, name: id } }); view.rerender(ui({})); }),
  };
}
const [UNSAVED, REVERTED] = [textFor('preferencesUnsaved', 'ko'), textFor('preferenceReverted', 'ko')];

beforeEach(() => { raised = []; ids = new Set(); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the language of the toasts (#4783)', () => {
  it('is the one on the screen when the account has none and the browser has English', async () => {
    localStorage.setItem('platform:lang', 'en');
    await open();
    await settle(() => { preferences.set('theme', 'violet', REVERT); preferences.set('motion', 'on'); });
    await settle();
    expect(new Set(shown)).toEqual(new Set([textFor('preferenceReverted', 'en'), textFor('preferencesUnsaved', 'en')]));
  });

  it('follows a change of the language while the toast is still there', async () => {
    await open();
    await settle(() => { preferences.set('motion', 'on'); });
    expect(shown).toEqual([UNSAVED]);
    await settle(() => { preferences.set('lang', 'en'); });
    expect(shown).toEqual([textFor('preferencesUnsaved', 'en')]);
  });
});

describe('a failure told beside its setting (#4783)', () => {
  it.each<[string, string, JsonValue, object | undefined]>([['waits', 'lang', 'ko', undefined], ['was given up', 'theme', 'violet', REVERT]])('raises no toast for a value that %s', async (_, key, value, options) => {
    const f = await open({ theme: 'blue' });
    await f.tell({ [key]: value });
    await settle(() => { preferences.set(key, value, options); });
    expect(raised).toEqual([]);
  });

  it.each<[string, string, JsonValue, object | undefined, string]>([['waits', 'lang', 'ko', undefined, UNSAVED], ['was given up', 'theme', 'violet', REVERT, REVERTED]])('raises the toast when nobody tells the value that %s, or an item tells another value', async (_, key, value, options, text) => {
    const f = await open({ theme: 'blue' });
    await settle(() => { preferences.set(key, value, options); });
    expect(raised).toEqual([text]);
    f.control.refuse = false;
    await settle(() => { preferences.set('lang', 'ko'); });
    f.control.refuse = true;
    await f.tell({ [key]: 'another' });
    raised = [];
    await settle(() => { preferences.set(key, value, options); });
    expect(raised).toEqual([text]);
  });

  it('raises the toast for another key, in the same batch or later', async () => {
    const f = await open();
    await f.tell({ lang: 'ko' });
    await settle(() => { preferences.set('lang', 'ko'); });
    expect(raised).toEqual([]);
    await settle(() => { preferences.set('lastScope', 's1'); });
    expect(raised).toEqual([UNSAVED]);
  });

  it('raises the toast for a value that fails again after its item went away', async () => {
    const f = await open();
    await f.tell({ lang: 'ko' });
    await settle(() => { preferences.set('lang', 'ko'); });
    await f.tell({});
    expect(raised).toEqual([]);
    await settle(() => { preferences.retry(); });
    expect(raised).toEqual([UNSAVED]);
  });

  it('raises the toast when the same value fails again after everything was saved', async () => {
    const f = await open();
    told.tell('lang', 'ko', LABEL.lang!);
    await settle(() => { preferences.set('lang', 'ko'); });
    expect(raised).toEqual([]);
    f.control.refuse = false;
    await settle(() => { preferences.set('lang', 'en'); });
    f.control.refuse = true;
    await settle(() => { preferences.set('lang', 'ko'); });
    expect(raised).toEqual([UNSAVED]);
  });

  it('raises nothing when the item goes away after the value was saved', async () => {
    const f = await open();
    await f.tell({ lang: 'ko' });
    await settle(() => { preferences.set('lang', 'ko'); });
    f.control.refuse = false;
    await settle(() => { preferences.retry(); });
    await f.tell({});
    expect(raised).toEqual([]);
  });

  it('tells a new write of a value whose failure a toast already told', async () => {
    const f = await open({ theme: 'green' });
    told.tell('theme', 'violet', LABEL.theme!);
    await settle(() => { preferences.set('theme', 'violet', REVERT); });
    await settle(() => { told.handoff('theme'); });
    expect(raised).toEqual([REVERTED]);
    await settle(() => { preferences.set('theme', 'violet', REVERT); });
    expect(raised).toEqual([REVERTED, REVERTED]);
    expect(f.control.values).toEqual({ theme: 'green' });
  });

  it('rewords a handed-over toast text and detail in place, and never leaks it to another account or stopped controller', async () => {
    const f = await open({ theme: 'green' });
    told.tell('theme', 'violet', LABEL.theme!);
    await settle(() => { preferences.set('theme', 'violet', REVERT); });
    expect(shownToasts).toEqual([]);
    await settle(() => { told.handoff('theme'); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([{ text: REVERTED, detail: '화면 테마' }]);
    const toastId = shownToasts[0]!.id;
    f.control.refuse = false;
    await settle(() => { preferences.set('lang', 'en'); });
    expect(shownToasts).toHaveLength(1);
    expect(shownToasts[0]!.id).toBe(toastId);
    expect(shownToasts[0]!.text).toBe(textFor('preferenceReverted', 'en'));
    expect(shownToasts[0]!.detail).toBe('Theme');
    // A stopped controller or another account never raises a toast for the old account's handoff.
    f.control.refuse = true;
    const oldTold = told;
    told.tell('lang', 'ko', LABEL.lang!);
    await settle(() => { preferences.set('lang', 'ko'); });
    await f.switchUser('u2');
    await settle(() => { oldTold.handoff('lang'); });
    expect(shownToasts).toEqual([]);
  });

  it('still raises a general toast for a new key after a handed-over Motion toast is dismissed', async () => {
    await open();
    told.tell('motion', 'reduce', LABEL.motion!);
    await settle(() => { preferences.set('motion', 'reduce'); });
    await settle(() => { told.handoff('motion'); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([{ text: UNSAVED, detail: '움직임' }]);
    await settle(() => { dismissToast(shownToasts[0]!.id); });
    expect(shownToasts).toEqual([]);
    await settle(() => { preferences.set('favorites', ['home']); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([{ text: UNSAVED, detail: undefined }]);
  });

  it('joins an unowned failure with a named failure into one toast with Other settings', async () => {
    const f = await open();
    let release!: () => void;
    f.control.gate = new Promise<void>(resolve => { release = resolve; });
    told.tell('motion', 'reduce', LABEL.motion!);
    await settle(() => {
      preferences.set('motion', 'reduce');
      preferences.set('favorites', ['home']);
      told.handoff('motion');
    });
    expect(shownToasts).toEqual([]);
    await settle(release);
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: '움직임, 다른 설정' },
    ]);
  });

  it('joins Motion, Language and Favorite into one toast, and silences a second refused favorite in the same outage', async () => {
    const f = await open();
    let release!: () => void;
    f.control.gate = new Promise<void>(resolve => { release = resolve; });
    told.tell('motion', 'reduce', LABEL.motion!);
    told.tell('lang', 'ko', LABEL.lang!);
    await settle(() => {
      preferences.set('motion', 'reduce');
      preferences.set('lang', 'ko');
      preferences.set('favorites', ['home']);
      told.handoff('motion');
      told.handoff('lang');
    });
    expect(shownToasts).toEqual([]);
    await settle(release);
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: '움직임, 언어, 다른 설정' },
    ]);
    await settle(() => { dismissToast(shownToasts[0]!.id); });
    expect(shownToasts).toEqual([]);
    await settle(() => { preferences.set('favorites', ['home', 'second']); });
    expect(shownToasts).toEqual([]);
  });

  it('joins two named failures into one toast and still tells a later refused favorite', async () => {
    const f = await open();
    let release!: () => void;
    f.control.gate = new Promise<void>(resolve => { release = resolve; });
    told.tell('motion', 'reduce', LABEL.motion!);
    told.tell('lang', 'ko', LABEL.lang!);
    await settle(() => {
      preferences.set('motion', 'reduce');
      preferences.set('lang', 'ko');
      told.handoff('motion');
      told.handoff('lang');
    });
    await settle(release);
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: '움직임, 언어' },
    ]);
    await settle(() => { dismissToast(shownToasts[0]!.id); });
    expect(shownToasts).toEqual([]);
    await settle(() => { preferences.set('favorites', ['home']); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: undefined },
    ]);
  });

  it('joins an unowned revert with a named revert into one toast with Other settings', async () => {
    const f = await open({ theme: 'green' });
    let releaseFirst!: () => void, releaseBatch!: () => void;
    f.control.refuse = false;
    f.control.gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    await settle(() => { preferences.set('lang', 'ko'); });
    told.tell('theme', 'violet', LABEL.theme!);
    await settle(() => {
      preferences.set('theme', 'violet', REVERT);
      preferences.set('other', 'x', REVERT);
      told.handoff('theme');
    });
    f.control.gate = new Promise<void>(resolve => { releaseBatch = resolve; });
    await settle(releaseFirst);
    expect(shownToasts).toEqual([]);
    f.control.refuse = true;
    f.control.gate = null;
    await settle(releaseBatch);
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: REVERTED, detail: '화면 테마, 다른 설정' },
    ]);
  });

  it('rewords a joined list in place when the language changes', async () => {
    const f = await open();
    let release!: () => void;
    f.control.gate = new Promise<void>(resolve => { release = resolve; });
    told.tell('motion', 'reduce', LABEL.motion!);
    told.tell('lang', 'ko', LABEL.lang!);
    await settle(() => {
      preferences.set('motion', 'reduce');
      preferences.set('lang', 'ko');
      preferences.set('favorites', ['home']);
      told.handoff('motion');
      told.handoff('lang');
    });
    await settle(release);
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: '움직임, 언어, 다른 설정' },
    ]);
    const toastId = shownToasts[0]!.id;
    f.control.refuse = false;
    await settle(() => { preferences.set('lang', 'en'); });
    expect(shownToasts).toHaveLength(1);
    expect(shownToasts[0]!.id).toBe(toastId);
    expect(shownToasts[0]!.text).toBe(textFor('preferencesUnsaved', 'en'));
    expect(shownToasts[0]!.detail).toBe('Motion, Language, Other settings');
  });

  it('keeps a co-failed background recents write silent while an item tells a failure and on handoff', async () => {
    const f = await open();
    let releaseFirst!: () => void, releaseBatch!: () => void;
    f.control.refuse = false;
    f.control.gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    await settle(() => { preferences.set('lang', 'ko'); });
    await f.tell({ motion: 'reduce' });
    // Queue both recents and motion behind the first write so one refused patch holds both before Teller's effect calls tell.
    await settle(() => {
      preferences.set('recents', [{ menuId: 'home', url: '/?q=2', at: 1 }]);
      preferences.set('motion', 'reduce');
    });
    f.control.gate = new Promise<void>(resolve => { releaseBatch = resolve; });
    await settle(releaseFirst);
    f.control.refuse = true;
    f.control.gate = null;
    await settle(releaseBatch);
    expect(f.control.patches.some(set => Boolean(set && 'recents' in set && 'motion' in set))).toBe(true);
    expect(shownToasts).toEqual([]);
    await settle(() => { told.handoff('motion'); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: '움직임' },
    ]);
  });

  it.each<[string, string, () => void, boolean]>([
    ['recovery from unsaved Motion', 'motion', () => { told.tell('motion', 'reduce', LABEL.motion!); preferences.set('motion', 'reduce'); }, true],
    ['recovery from reverted Theme', 'theme', () => { told.tell('theme', 'violet', LABEL.theme!); preferences.set('theme', 'violet', REVERT); }, true],
    ['reverted Theme alone without an intervening save (C9)', 'theme', () => { told.tell('theme', 'violet', LABEL.theme!); preferences.set('theme', 'violet', REVERT); }, false],
  ])('tells a refused visit again after %s', async (_, key, failNamed, recover) => {
    const f = await open({ theme: 'green' });
    await settle(failNamed);
    await settle(() => { told.handoff(key); });
    expect(shownToasts).toHaveLength(1);
    await settle(() => { dismissToast(shownToasts[0]!.id); });
    if (recover) {
      f.control.refuse = false;
      await settle(() => { preferences.set('lang', 'ko'); });
      f.control.refuse = true;
    }
    await settle(() => { preferences.set('recents', [{ menuId: 'home', url: '/?q=2', at: 1 }]); });
    expect(shownToasts.map(({ text, detail }) => ({ text, detail }))).toEqual([
      { text: UNSAVED, detail: undefined },
    ]);
  });
});
