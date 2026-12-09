// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type MenuAction } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { PROJECT_MANAGE, type Model } from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

const modelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const model: Model = {
  id: modelId, code: 'MODEL-A', name: '개발 모델', vendorName: '설비사', vendorId: modelId, processes: [],
  updatedAt: '2026-11-07T00:00:00Z', validation: 'none', pendingRequests: 0, gateDecision: null, project: null,
};
const registry = createRegistry({
  permissions: [PROJECT_MANAGE],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['a', 'b'] as const)('variant %s opens the real create form, searches names and submits the chosen id', async variant => {
  const restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const savedViews = {
    ...createFakeSavedViewStore(),
    searchPeople: async (query: string) => query === '김민준' ? [
      { userId: 'u-kimminjun-a', displayName: '김민준', affiliation: '포토공정1팀' },
      { userId: 'u-kimminjun-b', displayName: '김민준', affiliation: '설비기술팀' },
    ] : [],
  };
  const actions: MenuAction[] = [];
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'engineer', name: '한지우' } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async query => ({
      outcome: 'ok', data: query.endpoint === 'logLifecycle.models' ? { rows: [model], total: 1 } : null,
      assessments: [], trust: null, correlationId: 'fixture',
    }) as ApiResponse<never>,
    menuAction: async request => {
      actions.push(request);
      return { outcome: 'ok', data: {}, fieldErrors: [], correlationId: 'fixture', version: '1', replayed: false };
    },
  });
  window.history.replaceState(null, '', `/logDev/log-models?v=1&variant=${variant}`);
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const field = await screen.findByRole('combobox', { name: '담당자' });
    expect(field).toHaveAccessibleDescription('한지우');
    if (variant === 'a') fireEvent.click(field);
    const input = variant === 'a' ? screen.getByRole('textbox', { name: '담당자' }) : field;
    fireEvent.change(input, { target: { value: '김민준' } });
    fireEvent.click(await screen.findByRole('option', { name: '김민준 (설비기술팀)' }));
    expect(field).toHaveAccessibleDescription('김민준 설비기술팀');
    expect(document.body.textContent).not.toContain('u-kimminjun-b');
    fireEvent.click(within(field.closest('form')!).getByRole('button', { name: '개발 건 만들기' }));
    await waitFor(() => expect(actions).toHaveLength(1));
    expect(actions[0]).toMatchObject({ action: 'logLifecycle.projectCreate', input: { modelId, kind: 'new', ownerActorId: 'u-kimminjun-b', softwareId: null, targetDate: null } });
  } finally {
    cleanup();
    restoreGeometry();
  }
});
