// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { Cpu } from 'lucide-react';
import {
  actions, FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE,
} from '../../endpoints';
import { manifests } from '../../index';
import { protectedLifecycleApi } from '../lifecycleApi';

const permissions = [FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE];
const space = spaceId('logDev');
const label = { ko: '로그', en: 'Log' };
const registry = createRegistry({
  permissions,
  spaces: [{ id: space, label, description: label, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label, icon: Cpu, space }],
  menus: manifests,
});
const projectId = '14470000-0000-4000-8000-000000000101';
afterEach(cleanup);

it.each([
  'requestCreate', 'itemDecide', 'gateDecide', 'roundOpen', 'roundClose', 'projectMaterialAttach', 'projectMaterialDelete', 'roundLogFileDelete',
])('refreshes the mounted workspace after %s', async name => {
  let version = '1';
  const session = testSession(['platform:view', 'console:access', ...permissions]);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async request => {
      expect(request.endpoint).toBe('logLifecycle.roundWorkspace');
      expect(request.params).toEqual({ projectId });
      return { outcome: 'ok', data: { project: { version } }, assessments: [], trust: null, correlationId: 'read' };
    },
    menuAction: async request => {
      expect(request.action).toBe(`logLifecycle.${name}`);
      version = '2';
      return { outcome: 'ok', data: null, fieldErrors: [], replayed: false, version, correlationId: 'write' };
    },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>;
  }
  const { result } = renderHook(() => ({
    read: protectedLifecycleApi.useRead<{ project: { version: string } }>('roundWorkspace', { projectId }),
    write: protectedLifecycleApi.useAction(name),
  }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.read.data?.project.version).toBe('1'));
  const options = actions[name]?.concurrency === 'version' ? { expectedVersion: '1' } : undefined;
  await act(async () => { expect((await result.current.write.run({}, options)).outcome).toBe('ok'); });
  await waitFor(() => expect(result.current.read.data?.project.version).toBe('2'));
});
