// @vitest-environment jsdom
// The page's own Kernel guard over an unsent Baseline reason (#4801). The feature package tests every way out inside the page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Ruler } from 'lucide-react';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { KernelFormSurfaceHost } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { manifests } from '../../index';
import { DATASET_APPROVE, datasetEndpoints } from '../../endpoints';
import DatasetsPage from '../DatasetsPage';

const DATASET = '00000005-0000-4000-8000-000000000001';
const REVISION = '00000005-0000-4000-8000-000000000002';
const BASELINE = '00000005-0000-4000-8000-000000000003';
const AT = '2026-11-08T11:40:00Z';
const owner = { id: 'owner', displayName: '합성 담당자' };
const dataset = {
  id: DATASET, name: '합성 데이터셋', purpose: null, owner, shareScope: 'private', modelIds: [], scenarioTags: [], status: 'active', synthetic: true,
  revisionCount: 1, latestRevisionSeq: 1, version: '1', createdAt: AT, updatedAt: AT,
  revisions: [{
    id: REVISION, seq: 1, sourceOwner: 'team', fileCount: 1, digest: 'sha256:abc', inputMeta: {}, note: null, createdBy: owner, createdAt: AT,
    availability: 'available', availabilityChecked: true, baselines: { draftCount: 1, supersededCount: 0, approved: null },
  }],
};
const baseline = {
  id: BASELINE, datasetId: DATASET, datasetRevisionId: REVISION, revisionSeq: 1, seq: 1, status: 'draft', profilePin: {}, expectationCount: 1, scopeCount: 1,
  author: owner, approvedBy: null, approvedAt: null, version: '1', stale: null, expectedScope: [], expectations: [{ ruleId: 'R-01', expected: 'PASS' }], events: [],
};
const reads: Record<string, unknown> = {
  [datasetEndpoints.datasetDetail.id]: dataset,
  [datasetEndpoints.baselines.id]: { rows: [baseline], total: 1 },
  [datasetEndpoints.baselineDetail.id]: baseline,
};
const registry = createRegistry({
  permissions: [DATASET_APPROVE], menus: manifests,
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-datasets' }],
  groups: [{ id: groupId('logRules'), label: { ko: '기준', en: 'Rules' }, icon: Ruler, space: spaceId('logDev') }],
});

beforeEach(() => {
  const storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  storage.setItem('platform:lang', 'ko');
  stubCompactTableGeometry();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Leave() {
  const { navigate, linkTo } = usePlatform();
  const leave = useLeaveRequest();
  return <><button type="button" onClick={() => navigate(linkTo('log-datasets'))}>다른 메뉴</button>{leave && <p>이동 확인</p>}</>;
}
const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });
async function openReason(text?: string) {
  const session = testSession(['platform:view', DATASET_APPROVE]);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async req => ({ outcome: 'ok', data: reads[req.endpoint] ?? null, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>,
  });
  window.history.replaceState(null, '', `/log/datasets/${DATASET}`);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><KernelFormSurfaceHost>
    <DatasetsPage params={{ datasetId: DATASET }} /><Leave />
  </KernelFormSurfaceHost></PlatformProvider></I18nProvider>);
  await screen.findByRole('tablist');
  tab('Baseline');
  const field = await screen.findByRole('textbox', { name: /사유/ });
  if (text) fireEvent.change(field, { target: { value: text } });
}

it('asks before another menu drops an unsent Baseline reason', async () => {
  await openReason('보내지 않은 글');
  fireEvent.click(screen.getByRole('button', { name: '다른 메뉴' }));
  expect(await screen.findByText('이동 확인')).toBeTruthy();
  expect(window.location.pathname).toBe(`/logDev/log-dataset/${DATASET}`);
});

it('leaves at once with nothing typed', async () => {
  await openReason();
  fireEvent.click(screen.getByRole('button', { name: '다른 메뉴' }));
  await waitFor(() => expect(window.location.pathname).toBe('/logDev/log-datasets'));
  expect(screen.queryByText('이동 확인')).toBeNull();
});

it('asks once, not twice, when another tab drops the reason', async () => {
  await openReason('보내지 않은 글');
  tab('개요');
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
  await waitFor(() => expect(screen.getByRole('tab', { name: '개요' }).getAttribute('aria-selected')).toBe('true'));
  expect(screen.queryByText('이동 확인')).toBeNull();
});
