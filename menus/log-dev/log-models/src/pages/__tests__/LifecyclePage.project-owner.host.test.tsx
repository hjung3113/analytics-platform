// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse, type MenuAction, type PeopleSearch } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, useSessionDraft } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { useState } from 'react';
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

function DraftProbe() {
  const [shown, setShown] = useState(false);
  return <><button onClick={() => setShown(true)}>Inspect draft</button>{shown && <DraftSnapshot />}</>;
}

function DraftSnapshot() {
  const { global } = usePlatform();
  const [draft] = useSessionDraft(JSON.stringify(['registration', global.scopeId, modelId]), undefined);
  return <output aria-label="Registration draft">{JSON.stringify(draft)}</output>;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps the stored name and affiliation in Registration and its draft', async () => {
  const displayName = 'old@example.test';
  const restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const legacyOwner = { userId: 'u-kimminjun-b', displayName, affiliation: '설비기술팀' };
  const searchPeople = vi.fn<PeopleSearch>(async (query, _signal, options) => query === displayName ? [
    { userId: 'u-kimminjun-a', displayName, affiliation: '포토공정1팀' },
    options?.personPresentation
      ? { ...legacyOwner, displayName: 'Na', disambiguation: 'Na@first.test' }
      : legacyOwner,
  ] : []);
  const savedViews = { ...createFakeSavedViewStore(), searchPeople };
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
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost /><DraftProbe />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const field = await screen.findByRole('combobox', { name: '담당자' });
    expect(field).toHaveAccessibleDescription('한지우');
    fireEvent.click(field);
    const input = screen.getByRole('textbox', { name: '담당자' });
    fireEvent.change(input, { target: { value: displayName } });
    fireEvent.click(await screen.findByRole('option', { name: `${displayName} (설비기술팀)` }));
    expect(field).toHaveAccessibleDescription(`${displayName} (설비기술팀)`);
    expect(searchPeople).toHaveBeenCalledWith(displayName, expect.any(AbortSignal));
    expect(document.body.textContent).not.toContain('u-kimminjun-b');
    fireEvent.click(screen.getByRole('button', { name: 'Inspect draft' }));
    const draft = JSON.parse(screen.getByLabelText('Registration draft').textContent ?? '');
    expect(draft.form.owner).toEqual(legacyOwner);
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '로그 없이 등록' }));
    const owner = await screen.findByText('담당', { selector: 'dt' });
    expect(owner.nextElementSibling?.textContent).toBe(displayName);
    expect(document.body.textContent).not.toContain('Na@first.test');
    fireEvent.click(screen.getByRole('button', { name: '등록' }));
    await waitFor(() => expect(actions).toHaveLength(1));
    expect(actions[0]).toMatchObject({ action: 'logLifecycle.projectCreate', input: { modelId, kind: 'new', ownerActorId: 'u-kimminjun-b', softwareId: null, targetDate: null } });
  } finally {
    cleanup();
    restoreGeometry();
  }
});

it.each([
  ['blank', ''],
  ['whitespace-only', '   '],
  ['bare UUID', '99999999-9999-4999-8999-999999999999'],
] as const)('omits invalid %s user.name from owner candidates and validates owner on the review step after late search', async (_kind, rawName) => {
  const restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  let resolveSearch: ((list: Array<{ userId: string; displayName: string; affiliation: string }>) => void) | undefined;
  const savedViews = {
    ...createFakeSavedViewStore(),
    searchPeople: () => new Promise<Array<{ userId: string; displayName: string; affiliation: string }>>(resolve => { resolveSearch = resolve; }),
  };
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'engineer', name: rawName } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async query => ({
      outcome: 'ok', data: query.endpoint === 'logLifecycle.models' ? { rows: [model], total: 1 } : null,
      assessments: [], trust: null, correlationId: 'fixture',
    }) as ApiResponse<never>,
  });
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const field = await screen.findByRole('combobox', { name: '담당자' });
    expect(field).not.toHaveAccessibleDescription('99999999-9999-4999-8999-999999999999');
    fireEvent.click(field);
    expect(screen.queryByRole('option')).toBeNull();
    const input = screen.getByRole('textbox', { name: '담당자' });
    fireEvent.change(input, { target: { value: '검색' } });
    await waitFor(() => expect(resolveSearch).toBeDefined());
    resolveSearch!([{ userId: 'u-bad-owner', displayName: rawName, affiliation: '공정팀' }]);
    const option = await screen.findByRole('option', { name: /이름 확인 불가/ });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '로그 없이 등록' }));
    const ownerDt = await screen.findByText('담당', { selector: 'dt' });
    expect(ownerDt.nextElementSibling?.textContent).toBe('이름 확인 불가');
    expect(ownerDt.nextElementSibling?.textContent).not.toContain('99999999-9999-4999-8999-999999999999');
  } finally {
    cleanup();
    restoreGeometry();
  }
});

it('opens the real create form, searches names and submits the chosen id', async () => {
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
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const field = await screen.findByRole('combobox', { name: '담당자' });
    expect(field).toHaveAccessibleDescription('한지우');
    fireEvent.click(field);
    const input = screen.getByRole('textbox', { name: '담당자' });
    fireEvent.change(input, { target: { value: '김민준' } });
    fireEvent.click(await screen.findByRole('option', { name: '김민준 (설비기술팀)' }));
    expect(field).toHaveAccessibleDescription('김민준 (설비기술팀)');
    expect(document.body.textContent).not.toContain('u-kimminjun-b');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '로그 없이 등록' }));
    fireEvent.click(screen.getByRole('button', { name: '등록' }));
    await waitFor(() => expect(actions).toHaveLength(1));
    expect(actions[0]).toMatchObject({ action: 'logLifecycle.projectCreate', input: { modelId, kind: 'new', ownerActorId: 'u-kimminjun-b', softwareId: null, targetDate: null } });
  } finally {
    cleanup();
    restoreGeometry();
  }
});

it.each([
  ['blank', ''],
  ['whitespace-only', '   '],
  ['bare UUID', '99999999-9999-4999-8999-999999999999'],
] as const)('omits invalid %s user.name from owner candidates and validates owner on the review step after late search', async (_kind, rawName) => {
  const restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  let resolveSearch: ((list: Array<{ userId: string; displayName: string; affiliation: string }>) => void) | undefined;
  const savedViews = {
    ...createFakeSavedViewStore(),
    searchPeople: () => new Promise<Array<{ userId: string; displayName: string; affiliation: string }>>(resolve => { resolveSearch = resolve; }),
  };
  const session = testSession(['platform:view', PROJECT_MANAGE], { user: { id: 'engineer', name: rawName } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async query => ({
      outcome: 'ok', data: query.endpoint === 'logLifecycle.models' ? { rows: [model], total: 1 } : null,
      assessments: [], trust: null, correlationId: 'fixture',
    }) as ApiResponse<never>,
  });
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><DetailPanelSlotProvider>
      <LifecyclePage params={{}} /><DetailHost />
    </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
    const field = await screen.findByRole('combobox', { name: '담당자' });
    expect(field).not.toHaveAccessibleDescription('99999999-9999-4999-8999-999999999999');
    fireEvent.click(field);
    expect(screen.queryByRole('option')).toBeNull();
    const input = screen.getByRole('textbox', { name: '담당자' });
    fireEvent.change(input, { target: { value: '검색' } });
    await waitFor(() => expect(resolveSearch).toBeDefined());
    resolveSearch!([{ userId: 'u-bad-owner', displayName: rawName, affiliation: '공정팀' }]);
    const option = await screen.findByRole('option', { name: /이름 확인 불가/ });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '로그 없이 등록' }));
    const ownerDt = await screen.findByText('담당', { selector: 'dt' });
    expect(ownerDt.nextElementSibling?.textContent).toBe('이름 확인 불가');
    expect(ownerDt.nextElementSibling?.textContent).not.toContain('99999999-9999-4999-8999-999999999999');
  } finally {
    cleanup();
    restoreGeometry();
  }
});
