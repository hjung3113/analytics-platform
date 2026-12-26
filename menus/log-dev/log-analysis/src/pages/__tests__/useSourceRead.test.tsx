// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { ScrollText } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, menuPermission, spaceId, type ApiResponse, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../index';
import { useSourceRead } from '../useSourceRead';

type Row = { name: string };
// The menu's own endpoints never wait for a Scope, so this one stands for any gate that can close.
const endpoint = defineEndpoint<{ id: string }, Row>({
  id: 'logExplorer.fixture', menuId: 'log-explorer', paramKeys: { id: true }, permission: 'platform:view', requiresScope: true, context: {}, kinds: [], mergeTimeDomain: false,
});
const ok = (name: string): ApiResponse<Row> => ({ outcome: 'ok', data: { name }, assessments: [], trust: null, correlationId: name });

function mount(menuQuery: (signal?: AbortSignal) => Promise<ApiResponse<Row>>) {
  const registry = createRegistry({ permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }], groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }], menus: manifests });
  const session = testSession(['platform:view']);
  const validations: (() => void)[] = [];
  const validateScope: PlatformAdapter['validateScope'] = () => new Promise(resolve => { validations.push(() => resolve({ status: 'valid', grantedRooms: [] })); });
  const adapter = testAdapter({ session: () => session, validateScope, menuQuery: async (_request, signal) => await menuQuery(signal) as ApiResponse<never> });
  let read!: ReturnType<typeof useSourceRead<{ id: string }, Row>>;
  let platform!: ReturnType<typeof usePlatform>;
  function Probe() {
    const current = useSourceRead(endpoint, { id: 'one' });
    const host = usePlatform();
    useLayoutEffect(() => { read = current; platform = host; });
    return null;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Probe /></PlatformProvider></I18nProvider>);
  const changeScope = (scopeId: string) => act(() => platform.setGlobal({ scopeId }));
  changeScope('SITE-A');
  return {
    read: () => read,
    changeScope,
    openGate: async () => {
      await waitFor(() => expect(validations.length).toBeGreaterThan(0));
      await act(async () => { validations.splice(0).forEach(validate => validate()); });
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/log/explorer?v=1');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('hides an answer while the request gate is closed and reads again when it opens (#3930)', async () => {
  let call = 0;
  const f = mount(async () => ok(`answer ${++call}`));
  expect(f.read()).toMatchObject({ response: null, loading: false, cancelled: false, failed: false });
  await f.openGate();
  await waitFor(() => expect(f.read().response?.data).toEqual({ name: 'answer 1' }));

  f.changeScope('SITE-B');
  expect(f.read()).toMatchObject({ response: null, loading: false, cancelled: false, failed: false });

  await f.openGate();
  await waitFor(() => expect(f.read().response?.data).toEqual({ name: 'answer 2' }));
});

it('keeps a cancelled read cancelled until retry (#3930)', async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const f = mount(signal => { signals.push(signal); return signals.length === 1 ? new Promise(() => undefined) : Promise.resolve(ok('again')); });
  await f.openGate();
  await waitFor(() => expect(signals).toHaveLength(1));
  expect(f.read().loading).toBe(true);
  act(() => f.read().cancel());
  expect(signals[0]?.aborted).toBe(true);
  expect(f.read()).toMatchObject({ response: null, loading: false, cancelled: true, failed: false });
  act(() => f.read().retry());
  await waitFor(() => expect(f.read()).toMatchObject({ response: { data: { name: 'again' } }, cancelled: false }));
});

it('reports a rejected request as a failure that is not offered for retry (#3930)', async () => {
  const f = mount(() => Promise.reject(new TypeError('Failed to fetch')));
  await f.openGate();
  await waitFor(() => expect(f.read()).toMatchObject({ loading: false, failed: true, response: { outcome: 'error' } }));
  expect(f.read().response?.recovery).toBeUndefined();
});
