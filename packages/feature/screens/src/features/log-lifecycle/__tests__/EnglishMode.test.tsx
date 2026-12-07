import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { LifecycleApi, Model, QueueStatus, ReadState, RequestDetail, RequestRow, Round, RoundDetail, ScreenProps } from '../contracts';
import { ModelsScreen } from '../ModelsScreen';
import { RequestDrawer, RequestRegister, RequestsScreen } from '../RequestsScreen';
import { fakeUi } from './presentation';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AT = '2026-11-08T11:40:00Z';
const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const model: Model = { id: ID, code: 'ETCH-300', name: '식각', vendorName: '한빛설비', vendorId: ID, processes: [{ id: ID, name: '식각' }], updatedAt: AT, validation: 'incomplete', pendingRequests: 1, gateDecision: 'rejected', project: { projectId: ID, stage: 'alpha', latestRound: { id: ID, seq: 3, status: 'open' } } };
const requestRow: RequestRow = { id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'ETCH-300', softwareLabel: null, priority: 2, immediate: true, state: 'queued', attemptCount: 0, maxAttempts: 3, leaseExpiresAt: AT, lastHeartbeatAt: null, requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: null, latestVerdict: null, version: '1' };
const requestDetail: RequestDetail = { ...requestRow, state: 'succeeded', attempts: [{ id: 'a1', attemptNo: 1, outcome: 'succeeded', workerActorId: 'w1', verdict: 'incomplete', manifestMatches: false, counts: {}, requiredUnchecked: 1, ruleCount: 3, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '', ruleSet: { state: 'matched', ruleSetKey: 'core', revision: 'r1', isCurrent: false, status: 'retired' } }], cancelReason: null };
const roundDetail: RoundDetail = { id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const queueStatus: QueueStatus = { runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: false }, immediateLimit: 2, serverAt: AT, withinWindow: false };
const rounds: Round[] = [{ id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', sampleManifestDigest: '', specPin: null, note: null, version: '1', createdAt: AT }];

function makeProps(data: Record<string, unknown>): ScreenProps {
  const api: LifecycleApi = { useRead: <T,>(name: string): ReadState<T> => ({ status: 'done', data: (data[name] ?? null) as T | null, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) };
  return { api, ui: fakeUi({ drawer: p => <section role="dialog" aria-label={String(p.title)}>{p.subtitle}{p.body}<button type="button" onClick={p.requestClose}>Close</button></section> }), canProject: true, canRound: true, actorId: ID, setSelection: vi.fn() };
}

afterEach(cleanup);

describe('Scope A screens in English mode (#3722)', () => {
  it.each([
    ['ModelsScreen', () => <ModelsScreen {...makeProps({ models: { rows: [model], total: 1 }, vendors: { rows: [{ id: ID, name: '한빛설비' }], total: 1 }, processes: { rows: [{ id: ID, name: '식각' }], total: 1 } })} />, 'Filter & sort models', [1, 2]],
    ['RequestsScreen', () => <RequestsScreen {...makeProps({ requests: { rows: [requestRow], total: 1 }, queueStatus })} />, 'More filters (0)', [7]],
    ['RequestRegister', () => <RequestRegister {...makeProps({ models: { rows: [{ ...model, name: 'ETCH-300' }], total: 1 }, rounds: { rows: rounds }, queueStatus })} onClose={vi.fn()} />, null, []],
    ['RequestDrawer', () => <RequestDrawer {...makeProps({ requestDetail, roundDetail })} requestId={ID} onClose={vi.fn()} />, null, []],
  ] as const)('%s leaves no Hangul UI copy in English mode', (_name, renderScreen, disclosureName, dataCols) => {
    const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };
    const { container } = render(<MenuQueryHost navigate={vi.fn()} time={time} lang="en">{renderScreen()}</MenuQueryHost>);
    if (disclosureName) fireEvent.click(screen.getByRole('button', { name: disclosureName }));
    const clone = document.body.cloneNode(true) as HTMLElement;
    for (const tr of clone.querySelectorAll('tbody tr, [role="row"]')) {
      const cells = tr.querySelectorAll('td, [role="cell"]');
      for (const idx of dataCols) cells[idx]?.replaceChildren();
    }
    expect(container).toBeTruthy();
    expect(clone.textContent).not.toMatch(HANGUL);
  });
});
