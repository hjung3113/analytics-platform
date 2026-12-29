import { cleanup, render, waitFor } from '@testing-library/react';
import { AlertTriangle } from 'lucide-react';
import { createElement, Suspense } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isUuid, shortUuidsIn, spaceId, groupId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { manifests as defectsManifests } from '@ap/menu-log-cross';
// App parity covers the same exported source composed by the production assembly.
// eslint-disable-next-line no-restricted-imports -- this is the explicitly exported Start Board adapter consumed in main.tsx.
import { startBoardReviewSource } from '@ap/menu-log-my-work/start-board-review';
import { vfItemLabels } from '@/features/log-lifecycle/vf-item-labels';
import type { VfRow } from '@/features/log-lifecycle/VfReview.types';

const ITEM_A = '12345678-0000-4000-8000-000000000001';
const ITEM_B = '12345678-1000-4000-8000-000000000001';
const ITEM_C = '12345678-0100-4000-8000-000000000003';
const REQUEST = 'bbbbbbbb-0000-4000-8000-000000000004';
const PROJECT = 'cccccccc-0000-4000-8000-000000000005';
const ROUND = 'dddddddd-0000-4000-8000-000000000006';
const ATTEMPT = 'eeeeeeee-0000-4000-8000-000000000007';
const MODEL = 'ffffffff-0000-4000-8000-000000000008';
const ACTOR = '99999999-0000-4000-8000-000000000009';
const SHARED_TITLE = 'Valve timing mismatch';
const UNRELATED_TITLE = 'Engine state changed';
const EXPECTED = [
  `${SHARED_TITLE} · 12345678-0…`,
  `${SHARED_TITLE} · 12345678-1…`,
] as const;

const roundRow = (itemId: string, title: string): VfRow => ({
  requestId: REQUEST,
  attemptId: ATTEMPT,
  itemId,
  itemKind: 'single',
  reviewKind: 'defect_candidate',
  title,
  projectId: PROJECT,
  modelId: MODEL,
  modelCode: 'SYN-1',
  softwareLabel: '1.0',
  roundId: ROUND,
  roundSeq: 1,
  reviewState: 'missing',
  stale: false,
  pending: false,
  waitingReason: null,
  reasonReentryRequired: false,
  currentDecision: null,
  previousDecision: null,
  decisionVersion: 0,
  validationIssueId: null,
  confirmedDefect: false,
  staleReconfirmEligible: false,
  applyState: 'unapplied',
});

const startBoardRows = [
  { requestId: REQUEST, itemId: ITEM_A, title: SHARED_TITLE, modelCode: 'SYN-1', roundSeq: 1 },
  { requestId: REQUEST, itemId: ITEM_B, title: SHARED_TITLE, modelCode: 'SYN-1', roundSeq: 1 },
  { requestId: REQUEST, itemId: ITEM_C, title: UNRELATED_TITLE, modelCode: 'SYN-1', roundSeq: 1 },
] as const;

function defectRow(itemId: string, title: string) {
  return {
    requestId: REQUEST,
    projectId: PROJECT,
    roundId: ROUND,
    attemptId: ATTEMPT,
    modelId: MODEL,
    modelCode: 'SYN-1',
    softwareId: '11111111-0000-4000-8000-000000000010',
    softwareLabel: '1.0',
    roundSeq: 1,
    itemId,
    title,
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: 'Synthetic reason',
    applyState: 'applied',
    issueLink: 'none',
    validationIssueId: null,
    confirmation: {
      decisionId: '22222222-0000-4000-8000-000000000011',
      choice: 'confirm',
      classification: 'defect',
      version: 1,
      actor: { id: ACTOR, displayName: 'Reviewer' },
      recordedAt: '2026-12-01T00:20:00Z',
    },
  };
}

function defectResponse(rows: readonly ReturnType<typeof defectRow>[]) {
  return {
    rows: [...rows],
    total: rows.length,
    nextCursor: null,
    modelCounts: [{ modelId: MODEL, modelCode: 'SYN-1', count: rows.length }],
    reconfirm: { rows: [], total: 0, nextCursor: null, closedTotal: 0 },
  };
}

let restoreGeometry: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(1200);
  window.history.replaceState(null, '', '/log/defects?v=1');
});

afterEach(() => {
  cleanup();
  restoreGeometry?.();
  restoreGeometry = undefined;
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

async function renderDefects(rows: readonly ReturnType<typeof defectRow>[]) {
  const response = defectResponse(rows);
  const apiResponse = {
    outcome: 'ok',
    data: response as unknown,
    assessments: [],
    trust: null,
    correlationId: 'vf-label-parity',
  } as ApiResponse<never>;
  const registry = createRegistry({
    permissions: [],
    spaces: [{
      id: spaceId('log-dev'),
      label: { ko: '표준 로그 개발', en: 'Log dev' },
      description: { ko: '표준 로그 개발', en: 'Log dev' },
      homeMenuId: 'log-defects',
    }],
    groups: [{
      id: groupId('logCross'),
      label: { ko: '전체 모아 보기', en: 'Across models' },
      icon: AlertTriangle,
      space: spaceId('log-dev'),
    }],
    menus: defectsManifests,
  });
  const session = testSession(['platform:view'], { user: { id: ACTOR } });
  const defectsPage = defectsManifests.find(menu => menu.id === 'log-defects')?.component;
  if (!defectsPage) throw new Error('Missing Defects page manifest component');
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async () => apiResponse,
  });
  const view = render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <Suspense fallback={null}>{createElement(defectsPage, { params: {} })}</Suspense>
      </PlatformProvider>
    </I18nProvider>,
  );
  const labels = await waitFor(() => {
    const byId = (id: string) => {
      const match = [...view.container.querySelectorAll<HTMLElement>('[title]')]
        .find(element => element.getAttribute('title') === id);
      if (!match) throw new Error(`Missing Defects row label for ${id}`);
      return match.textContent?.trim() ?? '';
    };
    return [byId(ITEM_A), byId(ITEM_B)];
  });
  return labels;
}

it('uses the same shortest unique titled VF item labels across Round, Defects and Start Board', async () => {
  expect(isUuid(ITEM_A)).toBe(true);
  expect(isUuid(ITEM_B)).toBe(true);
  expect(ITEM_A.slice(0, 8)).toBe(ITEM_B.slice(0, 8));
  expect(ITEM_A[9]).not.toBe(ITEM_B[9]);

  const roundPair = [roundRow(ITEM_A, SHARED_TITLE), roundRow(ITEM_B, SHARED_TITLE)];
  const roundWithUnrelated = [...roundPair, roundRow(ITEM_C, UNRELATED_TITLE)];
  const roundLabels = vfItemLabels(roundWithUnrelated, shortUuidsIn);
  const roundPairLabels = vfItemLabels(roundPair, shortUuidsIn);
  expect([roundLabels.get(ITEM_A), roundLabels.get(ITEM_B)]).toEqual(EXPECTED);
  expect([roundPairLabels.get(ITEM_A), roundPairLabels.get(ITEM_B)]).toEqual(EXPECTED);

  const startBoardWithUnrelated = startBoardReviewSource.itemLabels(startBoardRows, { lang: 'en' });
  const startBoardPair = startBoardReviewSource.itemLabels(startBoardRows.slice(0, 2), { lang: 'en' });
  const visibleLabels = (labels: typeof startBoardWithUnrelated) => startBoardRows.slice(0, 2).map(row => {
    const parts = labels.get(row)!;
    return `${parts.itemText}${parts.requestSuffix}${parts.collisionSuffix ?? ''}`;
  });
  expect(visibleLabels(startBoardWithUnrelated)).toEqual(EXPECTED);
  expect(visibleLabels(startBoardPair)).toEqual(EXPECTED);

  const defectsWithUnrelated = await renderDefects([
    defectRow(ITEM_A, SHARED_TITLE),
    defectRow(ITEM_B, SHARED_TITLE),
    defectRow(ITEM_C, UNRELATED_TITLE),
  ]);
  cleanup();
  const defectsPair = await renderDefects([
    defectRow(ITEM_A, SHARED_TITLE),
    defectRow(ITEM_B, SHARED_TITLE),
  ]);
  expect(defectsWithUnrelated).toEqual(EXPECTED);
  expect(defectsPair).toEqual(EXPECTED);
});
