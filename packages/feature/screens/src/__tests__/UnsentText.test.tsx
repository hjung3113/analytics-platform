import { confirmedFixture } from '../test/confirmed-fixture';
// Unsent text of the Finding and Task forms (#4801): closing the form or leaving the page asks first, and nothing else does.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TaskRequestDto } from '@ap/feature-shared';
import { CreateFindingModal } from '../features/cross-system/create-finding/CreateFindingModal';
import { TaskRequestDraftCard } from '../features/cross-system/request-task/TaskRequestDraftCard';
import { AddEvidenceModal } from '../features/findings/components/FindingDetail/AddEvidenceModal';
import { TaskRequestDecisionDialog } from '../features/tasks/routes/task-requests/TaskRequestDecisionDialog';
import { CreateFindingFromClusterModal } from '../features/voc-cluster/components/modals/CreateFindingFromClusterModal';
import { type HostSeam, HostSeamProvider } from '../lib/host/host-seam';

const ID = '10000000-0000-4000-8000-000000000001', SYSTEM = '10000000-0000-4000-8000-000000000002';
const TEXT = '보내지 않은 글';
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const answer = (name: '계속 작성' | '버리기') => fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

/** Whether the page would have asked at the moment the form itself navigated. */
let askedOnNavigate: boolean | undefined;
const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  useNavigate: () => () => { askedOnNavigate = reloadAsks(); },
  useHere: () => '/vocs',
};

interface Owned { open: boolean; onClose: () => void }
const cluster = { id: ID, title: '묶음 제목', summary: '묶음 요약', members: [] };
const request = { id: ID, status: 'pending_review' } as unknown as TaskRequestDto;

/** The decision's reason lives in the panel, so its owner here keeps it as the panel does. */
function Decision({ open, onClose, send }: Owned & { send: () => Promise<boolean> }): React.ReactElement {
  const [value, setValue] = React.useState('');
  return <TaskRequestDecisionDialog dialog={open ? { requestId: ID, action: 'reject', value, error: null } : null} request={request} isSelfApproval={false}
    isSubmitting={false} onChange={setValue} onClose={onClose} onSubmit={event => { event.preventDefault(); void send().then(ok => { if (ok) onClose(); }); }} />;
}
function Draft({ open, onClose, send }: Owned & { send: () => Promise<boolean> }): React.ReactElement | null {
  return open ? <TaskRequestDraftCard sourceKind="VOC" sourceDisplayId="VOC-1" evidenceSummaryDefault="처음 근거" isSubmitting={false}
    onClose={onClose} onSubmit={() => void send().then(ok => { if (ok) onClose(); })} /> : null;
}

const send = async () => (await fetch('/send', { method: 'POST' })).ok;
const forms: Record<string, { draw: (owned: Owned) => React.ReactElement; field: string; others?: Record<string, string>; initial: string; submit: string; closes: string[]; navigates?: true }> = {
  'Finding from a VOC': {
    draw: owned => <CreateFindingModal vocId={ID} managedSystemId={SYSTEM} sourceAnalyticsAreaId={null} defaultTitle="처음 제목" {...owned} />,
    field: '요약', initial: '', submit: 'Finding 생성', closes: ['취소', '닫기'], navigates: true,
  },
  'Finding from a cluster': {
    draw: owned => <CreateFindingFromClusterModal cluster={cluster} writeTarget={confirmedFixture(cluster.id)} {...owned} />,
    field: '요약', initial: '묶음 요약', submit: 'Finding 생성', closes: ['취소', '닫기'], navigates: true,
  },
  'evidence': {
    draw: owned => <AddEvidenceModal canSubmit findingId={ID} managedSystemId={SYSTEM} {...owned} />,
    field: '인용 / 요약', initial: '', submit: '추가', closes: ['취소', '닫기'],
  },
  'Task request draft': {
    draw: owned => <Draft {...owned} send={send} />,
    field: '요청 결과', initial: '', submit: '요청 등록', closes: ['초안 닫기'],
  },
  'Task request decision': {
    draw: owned => <Decision {...owned} send={send} />,
    field: '반려 사유', initial: '', submit: '반려', closes: ['취소', '닫기'],
  },
};

const originalFetch = globalThis.fetch;
let writes = 0;
let status = 201;
beforeEach(() => {
  writes = 0; status = 201; askedOnNavigate = undefined;
  globalThis.fetch = vi.fn(async (_url, init) => {
    const write = init?.method === 'POST';
    if (write) writes += 1;
    const failed = write && status !== 201;
    const body = !write ? { items: [], total: 0 } : failed ? { error: { code: 'internal.unexpected', message: 'x' } } : { id: ID };
    return new Response(JSON.stringify(body), { status: write ? status : 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

describe.each(Object.entries(forms))('%s', (_name, { draw, field, initial, submit, closes, navigates }) => {
  function mount() {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    function Owner(): React.ReactElement {
      const [open, setOpen] = React.useState(true);
      return draw({ open, onClose: () => { onClose(); setOpen(false); } });
    }
    render(<HostSeamProvider value={seam}><QueryClientProvider client={client}><Owner /></QueryClientProvider></HostSeamProvider>);
    return onClose;
  }
  const input = () => screen.getByRole('textbox', { name: new RegExp(`^${field}`) });
  const type = (value = TEXT) => fireEvent.change(input(), { target: { value } });

  it.each(closes)('asks before «%s»', async close => {
    const onClose = mount();
    type();
    press(close);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(input()).toHaveValue(TEXT);
    expect(onClose).not.toHaveBeenCalled();
    press(close);
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });

  it('asks before Escape closes it', () => {
    const onClose = mount();
    type();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(asking()).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('asks before the page goes away', () => {
    mount();
    type();
    expect(reloadAsks()).toBe(true);
  });

  it('asks nothing when the text is as it opened', async () => {
    const onClose = mount();
    expect(reloadAsks()).toBe(false);
    type();
    type(initial);
    await waitFor(() => expect(reloadAsks()).toBe(false));
    press(closes[0] as string);
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks nothing after it was sent', async () => {
    const onClose = mount();
    type();
    press(submit);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
    if (navigates) expect(askedOnNavigate).toBe(false);
  });

  it('keeps the text and still asks when the send failed', async () => {
    status = 500;
    const onClose = mount();
    type();
    press(submit);
    await waitFor(() => expect(writes).toBe(1));
    await waitFor(() => expect(screen.getByRole('button', { name: closes[0] as string })).toBeEnabled());
    expect(input()).toHaveValue(TEXT);
    press(closes[0] as string);
    expect(asking()).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a VOC whose title changes under the Finding form', () => {
  const view = (open: boolean, defaultTitle: string) => (
    <HostSeamProvider value={seam}><QueryClientProvider client={client}>
      <CreateFindingModal vocId={ID} managedSystemId={SYSTEM} sourceAnalyticsAreaId={null} defaultTitle={defaultTitle} open={open} onClose={onClose} />
    </QueryClientProvider></HostSeamProvider>
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const title = () => screen.getByRole('textbox', { name: /^제목/ });
  beforeEach(() => { client.clear(); onClose.mockClear(); });

  it('opens with the title of now, and asks nothing when nothing is written', () => {
    const { rerender } = render(view(false, '처음 제목'));
    rerender(view(false, '고친 제목'));
    rerender(view(true, '고친 제목'));
    expect(title()).toHaveValue('고친 제목');
    expect(reloadAsks()).toBe(false);
    press('취소');
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the open form as it is, written or not', () => {
    const { rerender } = render(view(true, '처음 제목'));
    rerender(view(true, '고친 제목'));
    expect(title()).toHaveValue('처음 제목');
    expect(reloadAsks()).toBe(false);
    fireEvent.change(title(), { target: { value: TEXT } });
    rerender(view(true, '또 고친 제목'));
    expect(title()).toHaveValue(TEXT);
    expect(reloadAsks()).toBe(true);
  });
});
