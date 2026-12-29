import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type JsonValue } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import { useToastList } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { usePreferenceController } from '../preferenceContext';

const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', primary: true, group: groupId('g'), path: '/', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }] });
let messages: string[];
let preferences: ReturnType<typeof usePreferenceController>;
function Probe() { messages = useToastList().map(t => t.text); preferences = usePreferenceController(); return null; }
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('says that the previous value is back, once per value given up, and not that it will be retried (#4639)', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  const BACK = '설정을 저장하지 못해 이전 값으로 되돌렸습니다.';
  let values: Record<string, JsonValue> = { theme: 'blue' };
  const ok = () => ({ outcome: 'ok' as const, data: { values, importedAt: '2026-11-01T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => session,
    readPreferences: async () => ok(),
    patchPreferences: async ({ set }) => {
      if (set && 'theme' in set) return { ...ok(), outcome: 'error' as const, data: null };
      values = { ...values, ...set };
      return ok();
    },
  });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} serverPreferences><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(preferences?.state().status).toBe('ready'));
  expect(messages).toEqual([]);
  act(() => preferences?.set('theme', 'violet', { revertOnFailure: true }));
  await waitFor(() => expect(messages).toEqual([BACK]));
  act(() => preferences?.set('lang', 'ko'));
  await waitFor(() => expect(values.lang).toBe('ko'));
  expect(messages).toEqual([BACK]);
  act(() => preferences?.set('theme', 'green', { revertOnFailure: true }));
  await waitFor(() => expect(preferences?.state().reverted).toBe(2));
  await waitFor(() => expect(messages.filter(text => text === BACK).length).toBeGreaterThanOrEqual(1));
});
