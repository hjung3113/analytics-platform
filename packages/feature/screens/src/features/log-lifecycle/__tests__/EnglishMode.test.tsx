import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { LifecycleApi, Model, QueueStatus, ReadState, RequestDetail, RequestRow, Round, RoundDetail, ScreenProps } from '../contracts';
import { LifecycleForm } from '../forms';
import { ModelsScreen } from '../ModelsScreen';
import { RequestDrawer, RequestRegister, RequestsScreen } from '../RequestsScreen';
import { fakeUi } from './presentation';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AT = '2026-11-08T11:40:00Z';
const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const MOCK_VALUES = ['한빛설비', '식각', '김개발'] as const;

const model: Model = { id: ID, code: 'ETCH-300', name: '식각', vendorName: '한빛설비', vendorId: ID, processes: [{ id: ID, name: '식각' }], updatedAt: AT, validation: 'incomplete', pendingRequests: 1, gateDecision: 'rejected', project: { projectId: ID, stage: 'alpha', latestRound: { id: ID, seq: 3, status: 'open' } } };
const unclassifiedModel: Model = { ...model, id: ID_2, code: 'CMP-120', processes: [], project: null };
const requestRow: RequestRow = { id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'ETCH-300', softwareLabel: null, priority: 2, immediate: true, state: 'queued', attemptCount: 0, maxAttempts: 3, leaseExpiresAt: AT, lastHeartbeatAt: null, requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: null, latestVerdict: null, version: '1' };
const unknownRequesterRow: RequestRow = { ...requestRow, id: ID_2, requestedBy: { id: ID_2, displayName: '' } };
const requestDetail: RequestDetail = { ...requestRow, state: 'succeeded', attempts: [{ id: 'a1', attemptNo: 1, outcome: 'succeeded', workerActorId: 'w1', verdict: 'incomplete', manifestMatches: false, counts: {}, requiredUnchecked: 1, ruleCount: 3, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '', ruleSet: { state: 'matched', ruleSetKey: 'core', revision: 'r1', isCurrent: false, status: 'retired' } }], cancelReason: null };
const roundDetail: RoundDetail = { id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const queueStatus: QueueStatus = { runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: false }, immediateLimit: 2, serverAt: AT, withinWindow: false };
const rounds: Round[] = [{ id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', sampleManifestDigest: '', specPin: null, note: null, version: '1', createdAt: AT }];

function makeProps(data: Record<string, unknown>): ScreenProps {
  const api: LifecycleApi = { useRead: <T,>(name: string): ReadState<T> => ({ status: 'done', data: (data[name] ?? null) as T | null, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) };
  return { api, ui: fakeUi({ drawer: p => <section role="dialog" aria-label={String(p.title)}>{p.subtitle}{p.body}<button type="button" onClick={p.requestClose}>Close</button></section> }), canProject: true, canRound: true, actorId: ID, setSelection: vi.fn() };
}

function stripKnownMockValues(text: string): string {
  let out = text;
  for (const value of MOCK_VALUES) out = out.replaceAll(value, '');
  return out;
}

afterEach(cleanup);

describe('Scope A screens in English mode (#3722)', () => {
  it.each([
    [
      'ModelsScreen',
      () => <ModelsScreen {...makeProps({ models: { rows: [model, unclassifiedModel], total: 2 }, vendors: { rows: [{ id: ID, name: '한빛설비' }], total: 1 }, processes: { rows: [{ id: ID, name: '식각' }], total: 1 } })} />,
      () => {
        const search = screen.getByRole('searchbox', { name: 'Search model code or name' });
        expect(search).toHaveAttribute('placeholder', 'Search model code or name');
        fireEvent.click(screen.getByRole('button', { name: 'Filter & sort models' }));
        expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
        expect(screen.getByText('Unclassified')).toBeTruthy();
      },
    ],
    [
      'RequestsScreen',
      () => <RequestsScreen {...makeProps({ requests: { rows: [requestRow, unknownRequesterRow], total: 2 }, queueStatus })} />,
      () => {
        expect(screen.getByRole('group', { name: 'Request state' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Run window details' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'More filters (0)' }));
        expect(screen.getByRole('textbox', { name: 'Model ID' })).toBeTruthy();
        expect(screen.getByLabelText('Requested from')).toBeTruthy();
        expect(screen.getByLabelText('Requested to (exclusive)')).toBeTruthy();
        expect(screen.getByText('Name unavailable')).toBeTruthy();
      },
    ],
    [
      'RequestRegister',
      () => <RequestRegister {...makeProps({ models: { rows: [{ ...model, name: 'ETCH-300' }], total: 1 }, rounds: { rows: rounds }, queueStatus })} onClose={vi.fn()} />,
      () => {
        expect(screen.getByRole('dialog', { name: 'Register request' })).toBeTruthy();
        expect(screen.getByRole('textbox', { name: 'Search models' })).toBeTruthy();
        expect(screen.getByRole('checkbox', { name: 'Allow outside the run window' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Register request' })).toBeTruthy();
      },
    ],
    [
      'RequestDrawer',
      () => <RequestDrawer {...makeProps({ requestDetail, roundDetail })} requestId={ID} onClose={vi.fn()} />,
      () => {
        expect(screen.getByRole('dialog', { name: 'Request detail' })).toBeTruthy();
        expect(screen.getByRole('region', { name: 'Attempt history' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Open Round results' })).toBeTruthy();
        expect(screen.getByText(/Ended requests cannot be re-run/)).toBeTruthy();
      },
    ],
  ] as const)('%s leaves no Hangul UI copy (including fallback cells) and exposes English accessible names', (_name, renderScreen, verify) => {
    const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };
    const { container } = render(<MenuQueryHost navigate={vi.fn()} time={time} lang="en">{renderScreen()}</MenuQueryHost>);
    verify();
    expect(container).toBeTruthy();
    expect(stripKnownMockValues(document.body.textContent ?? '')).not.toMatch(HANGUL);
  });

  it('re-renders RequestRegister validation errors in the new language when lang switches while open (#3722)', async () => {
    const user = userEvent.setup();
    const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };
    const screenProps = makeProps({ models: { rows: [{ ...model, name: 'ETCH-300' }], total: 1 }, rounds: { rows: rounds }, queueStatus });
    const ui = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={vi.fn()} time={time} lang={lang}>
        <RequestRegister {...screenProps} onClose={vi.fn()} />
      </MenuQueryHost>
    );
    const { rerender } = render(ui('ko'));
    await user.click(screen.getByRole('button', { name: '요청 등록' }));
    expect(screen.getByText('개발 건을 선택해 주세요.')).toBeTruthy();
    expect(document.getElementById('request-project')).toHaveFocus();

    rerender(ui('en'));
    expect(screen.queryByText('개발 건을 선택해 주세요.')).toBeNull();
    expect(screen.getByText('Select a development project.')).toBeTruthy();
    expect(document.getElementById('request-project')).toHaveAttribute('aria-invalid', 'true');
  });

  it('re-renders LifecycleForm validation errors in the new language when lang switches while open (#3722)', async () => {
    const user = userEvent.setup();
    const screenProps = makeProps({});
    const ui = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <LifecycleForm {...screenProps} name="projectUpdate" title={lang === 'ko' ? '개발 건 수정' : 'Update project'} initial={{ id: ID, ownerActorId: '', softwareId: '', targetDate: '' }} version="1" onClose={vi.fn()} />
      </MenuQueryHost>
    );
    const { rerender } = render(ui('ko'));
    await user.click(screen.getByRole('button', { name: '개발 건 수정' }));
    const control = screen.getByRole('textbox', { name: '담당 Actor ID' });
    expect(screen.getByText('담당 Actor ID를 입력해 주세요.')).toBeTruthy();
    expect(control).toHaveFocus();

    rerender(ui('en'));
    expect(screen.queryByText('담당 Actor ID를 입력해 주세요.')).toBeNull();
    expect(screen.getByText('Enter an owner Actor ID.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Owner Actor ID' })).toHaveAttribute('aria-invalid', 'true');
  });
});
