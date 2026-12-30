import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt } from '../../test-support';

const system = '11111111-1111-4111-8111-111111111111';
const actor = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const at = '2026-07-10T00:00:00.000Z';
const cluster = {
  id, workspace_id: system, primary_managed_system_id: system, created_by: actor,
  display_id: 'VCL-001', title: 'Authorized detail title', summary: '',
  status: 'draft', member_count: 0, members: [], linked_findings: [], created_at: at, updated_at: at,
};
const systemRow = {
  id: system, workspace_id: system, slug: 'test-system', name: 'Test System',
  external_key: null, default_owner_actor_id: null, default_owner_team_id: null,
  default_reviewer_actor_id: null, default_reviewer_team_id: null,
  archived_at: null, archived_by_actor_id: null, created_at: at, updated_at: at,
};
const denied = { code: 'permission.denied', message: 'Permission denied' };
const focus = () => new URLSearchParams(window.location.search).get('focus');
const otherSystem = '55555555-5555-4555-8555-555555555555';

function ChangeSystem() {
  const { setPage } = usePlatform();
  return <button data-testid="change-system" onClick={() => setPage({ managedSystem: otherSystem })}>다른 시스템</button>;
}

function holdRead() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

beforeAll(() => import('../FeatureClusters'), 60_000);
afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it.each(['automatic default', 'explicit selection', 'System change'] as const)(
  'hands off a pending create when the first list enables %s',
  async (scenario) => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    onTestFinished(() => {
      if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    });
    const previous = {
      ...cluster, id: '44444444-4444-4444-8444-444444444444', display_id: 'VCL-002', title: 'Existing cluster',
    };
    const firstList = holdRead();
    const post = holdRead();
    let posting = false;
    let created = false;
    vi.stubGlobal('localStorage', memoryStorage());
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      const path = url.pathname.replace('/api/features', '');
      if (path === '/me') return Response.json({
        actor: { id: actor, external_id: 'developer', email: 'developer@example.test', display_name: 'Developer', role_level: 'developer' },
        workspace_id: system,
      });
      if (path === '/me/permissions/scope') {
        return Response.json({ scope: { kind: 'scoped', managed_system_ids: [system, otherSystem] } });
      }
      if (path === '/managed-systems') return Response.json({ items: [systemRow], total: 1 });
      if (path === '/voc-clusters' && init?.method === 'POST') {
        posting = true;
        await post.promise;
        created = true;
        return Response.json(cluster);
      }
      if (path === '/voc-clusters') {
        await firstList.promise;
        if (url.searchParams.get('managed_system_id') === otherSystem) return Response.json({ items: [] });
        return Response.json({ items: created ? [previous, cluster] : [previous] });
      }
      if (path === `/voc-clusters/${previous.id}`) return Response.json(previous);
      if (path === `/voc-clusters/${id}`) return Response.json(cluster);
      return Response.json({ items: [], total: 0 });
    }));

    mountAt(`/flow/clusters?managedSystem=${system}`, { extra: <ChangeSystem /> });
    try {
      fireEvent.click(await screen.findByTestId('cluster-create-button', undefined, LAZY_MOUNT_WAIT));
      fireEvent.change(await screen.findByTestId('cluster-title-input'), { target: { value: 'Submitted title' } });
      const systems = screen.getByRole('combobox', { name: '시스템' });
      await waitFor(() => expect(systems.hasAttribute('disabled')).toBe(false));
      fireEvent.click(systems);
      fireEvent.click(await screen.findByRole('option', { name: 'Test System' }));
      fireEvent.click(screen.getByTestId('create-cluster-submit'));
      await waitFor(() => expect(posting).toBe(true));

      await act(async () => firstList.release());
      const rows = await screen.findByTestId('cluster-list');
      const existing = await within(rows).findByText(previous.title);
      if (scenario === 'explicit selection') {
        fireEvent.click(existing);
        await waitFor(() => expect(focus()).toBe(previous.id));
      }
      if (scenario === 'System change') {
        fireEvent.click(screen.getByTestId('change-system'));
        await waitFor(() => expect(new URLSearchParams(window.location.search).get('managedSystem')).toBe(otherSystem));
      }

      await act(async () => post.release());
      await waitFor(() => expect(screen.queryByTestId('create-cluster-submit')).toBeNull());
      const expectedFocus = scenario === 'automatic default' ? id : scenario === 'explicit selection' ? previous.id : null;
      await waitFor(() => expect(focus()).toBe(expectedFocus));
      if (scenario === 'System change') {
        expect(new URLSearchParams(window.location.search).get('managedSystem')).toBe(otherSystem);
      }
    } finally {
      await act(async () => { firstList.release(); post.release(); });
    }
  },
);

it.each(['user closes', 'detail refused', 'fresh scoped denial'] as const)(
  'reconciles the acknowledged selection when %s',
  async (scenario) => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    onTestFinished(() => {
      if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    });
    vi.stubGlobal('localStorage', memoryStorage());
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });

    let created = false;
    let listStarted = false;
    let scopeStarted = false;
    const list = holdRead();
    const scope = holdRead();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      const path = url.pathname.replace('/api/features', '');
      if (path === '/me') return Response.json({
        actor: { id: actor, external_id: 'developer', email: 'developer@example.test', display_name: 'Developer', role_level: 'developer' },
        workspace_id: system,
      });
      if (path === '/me/permissions/scope') {
        const read = url.searchParams.get('capability') === 'finding.read';
        if (read && created) {
          scopeStarted = true;
          await scope.promise;
        }
        return Response.json({ scope: { kind: 'scoped', managed_system_ids: read ? [] : [system] } });
      }
      if (path === '/me/permissions/check') {
        return Response.json({ state: 'blocked_non_requestable', decision: { allow: false } });
      }
      if (path === '/managed-systems') return Response.json({ items: [systemRow], total: 1 });
      if (path === '/voc-clusters' && init?.method === 'POST') {
        created = true;
        return Response.json({ ...cluster, title: 'Create response title' });
      }
      if (path === '/voc-clusters') {
        if (!created) return Response.json({ items: [] });
        listStarted = true;
        await list.promise;
        return Response.json({ items: scenario === 'user closes' ? [cluster] : [] });
      }
      if (path === `/voc-clusters/${id}`) {
        return scenario === 'detail refused' ? Response.json(denied, { status: 403 }) : Response.json(cluster);
      }
      return Response.json({ items: [], total: 0 });
    }));

    mountAt(`/flow/clusters?managedSystem=${system}`);
    const denial = '반복 VOC 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    await screen.findByText(denial, undefined, LAZY_MOUNT_WAIT);

    try {
      fireEvent.click(screen.getByTestId('cluster-create-button'));
      fireEvent.change(await screen.findByTestId('cluster-title-input'), { target: { value: 'Submitted title' } });
      const systems = screen.getByRole('combobox', { name: '시스템' });
      await waitFor(() => expect(systems.hasAttribute('disabled')).toBe(false));
      fireEvent.click(systems);
      fireEvent.click(await screen.findByRole('option', { name: 'Test System' }));
      fireEvent.click(screen.getByTestId('create-cluster-submit'));

      await waitFor(() => expect(listStarted && scopeStarted).toBe(true));
      const drawer = await screen.findByRole('complementary', { name: '상세 패널' });
      expect(focus()).toBe(id);
      expect(screen.getByText(denial)).toBeTruthy();
      if (scenario === 'detail refused') {
        expect(await within(drawer).findByTestId('cluster-detail-error')).toBeTruthy();
        expect(within(drawer).queryByText('Create response title') === null).toBe(true);
        expect(within(drawer).queryByText('Authorized detail title') === null).toBe(true);
        return;
      }

      expect(await within(drawer).findByText('Authorized detail title')).toBeTruthy();
      if (scenario === 'user closes') {
        fireEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));
        await waitFor(() => expect(focus()).toBe(null));
      }

      await act(async () => { list.release(); scope.release(); });
      if (scenario === 'user closes') {
        const rows = await screen.findByTestId('cluster-list');
        expect(await within(rows).findByText('Authorized detail title')).toBeTruthy();
      }
      await waitFor(() => expect(focus()).toBe(null));
    } finally {
      await act(async () => { list.release(); scope.release(); });
    }
  },
);
