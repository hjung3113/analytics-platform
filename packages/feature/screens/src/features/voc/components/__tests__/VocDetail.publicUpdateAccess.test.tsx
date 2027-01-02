// The detail's Public Update is armed by the same access answer as the post-confirm dialog: the one about its VOC's Managed System (#5010).
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: (await import('../triage/__tests__/textarea-editor')).TextareaEditor,
}));

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { useVocDetailParts } from '../detail/useVocDetailParts';

const VOC = '11111111-1111-4111-8111-111111111111';
const MS = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const REPORTER = '55555555-5555-4555-8555-555555555555';
const AT = '2026-11-20T00:00:00.000Z';
const TEXT = '작성 중인 답변';
const DETAIL = {
  id: VOC, display_id: 'VOC-1', title: '첫 번째 VOC', primary_managed_system_id: MS, analytics_area_id: null, reporter_id: REPORTER,
  owner_user_id: null, owner_team_id: null, severity: 'medium', reporter_facing_status: 'reviewing', triage_state: 'triaged',
  source_context: 'direct_use', created_at: AT, updated_at: AT, similar_count: 0, similar: { items: [] },
  description_rich_content: { type: 'doc', content: [] }, next_actions: [], next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] }, conversation_timeline: [], conversation_page: { has_more: false },
  permission_decisions: {}, attachments: [], attachment_count: 0,
};
const problem = (status: number, code: string) => Response.json({ code, message: 'no' }, { status });
const ALLOW = () => Response.json({ state: 'approved', decision: { allow: true } });
const DENY = () => Response.json({ state: 'request_access', decision: { allow: false } });

let client: QueryClient;
let check: () => Response | Promise<Response>;
/** What the check answers once a publish was refused. */
let afterPublish: typeof check;
let publishes: number;

beforeEach(() => {
  client = createFeatureQueryClient();
  check = ALLOW;
  afterPublish = DENY;
  publishes = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/me') {
      return Response.json({
        actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '운영자', role_level: 'developer' }, workspace_id: 'ws',
      });
    }
    if (url.pathname === '/me/permissions/check') {
      return url.searchParams.get('capability') === 'voc.triage' && url.searchParams.get('managed_system_id') === MS ? check() : ALLOW();
    }
    if (url.pathname === `/vocs/${VOC}`) return Response.json(DETAIL);
    if (url.pathname === `/vocs/${VOC}/public-updates` && init?.method === 'POST') {
      publishes += 1;
      check = afterPublish;
      return problem(403, 'permission.denied');
    }
    if (url.pathname === '/attachments' && init?.method === 'POST') {
      return Response.json({
        id: '66666666-6666-4666-8666-666666666666', name: 'note.txt', size_bytes: 5, mime_type: 'text/plain', uploaded_by_actor_id: ME, created_at: AT,
      }, { status: 201 });
    }
    return Response.json({ items: [], actors: [], teams: [], page: { has_more: false }, total: 0 });
  }));
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function Detail() {
  return <div>{useVocDetailParts({ vocId: VOC, onClose: () => undefined }).body}</div>;
}

async function write() {
  const host: HostSeam = {
    canLink: () => false, Link: ({ children }) => <a href="/">{children}</a>, useSearch: () => ({}), useNavigate: () => () => undefined,
    useHere: () => '/vocs', useTitle: () => undefined, notifyError: vi.fn(), notifySuccess: vi.fn(),
  };
  render(<QueryClientProvider client={client}><HostSeamProvider value={host}><Detail /></HostSeamProvider></QueryClientProvider>);
  const editor = (await screen.findAllByTestId<HTMLTextAreaElement>('draft-editor'))[0];
  if (editor === undefined) throw new Error('no editor');
  fireEvent.change(editor, { target: { value: TEXT } });
  return editor;
}
const publish = () => screen.getByRole('button', { name: '답변 공개' });
const asked = () => vi.mocked(fetch).mock.calls
  .filter(([url]) => String(url).includes('/me/permissions/check') && String(url).includes('voc.triage')).length;
const reread = () => act(async () => {
  await client.refetchQueries({ queryKey: ['permission-check'], type: 'active' });
  await new Promise((resolve) => setTimeout(resolve, 5));
});

it.each([['excludes the System', DENY, /권한이 없어/], ['fails', () => problem(503, 'internal.unexpected'), /확인하지 못했습니다/]])(
  'turns Publish off, says why and keeps the text when the check %s', async (_name, answer, reason) => {
    const editor = await write();
    await waitFor(() => expect(publish()).toBeEnabled());
    check = answer;
    await reread();
    expect(publish()).toBeDisabled();
    expect(screen.getByText(reason)).toBeVisible();
    expect(editor).toHaveValue(TEXT);
    check = ALLOW;
    await reread();
    await waitFor(() => expect(publish()).toBeEnabled());
    expect(screen.queryByText(reason)).toBeNull();
  },
);

it('asks for the access again when its own write is refused', async () => {
  const editor = await write();
  await waitFor(() => expect(publish()).toBeEnabled());
  fireEvent.click(publish());
  await waitFor(() => expect(publishes).toBe(1));
  await waitFor(() => expect(client.getQueryData(['permission-check', 'voc.triage', MS])).toMatchObject({ state: 'request_access' }));
  expect(publish()).toBeDisabled();
  expect(editor).toHaveValue(TEXT);
});

it('stays off after its own refused write until a check that started later answers', async () => {
  const editor = await write();
  await waitFor(() => expect(publish()).toBeEnabled());
  let answer!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  afterPublish = () => held.then((response) => response.clone());
  fireEvent.click(publish());
  await waitFor(() => expect(publishes).toBe(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(publish()).toBeDisabled();
  fireEvent.click(publish());
  expect(publishes).toBe(1);
  expect(editor).toBeInTheDocument();
  expect(editor).toHaveValue(TEXT);
  answer(ALLOW());
  await waitFor(() => expect(publish()).toBeEnabled());
});

it('keeps the file of an unsent internal comment through a refused publish and its check', async () => {
  const editor = await write();
  await waitFor(() => expect(publish()).toBeEnabled());
  fireEvent.click(screen.getByRole('tab', { name: '내부 코멘트' }));
  fireEvent.change(screen.getByTestId('internal-comment-attachment-dropzone-input'), {
    target: { files: [new File(['hello'], 'note.txt', { type: 'text/plain' })] },
  });
  const file = await screen.findByTestId('attachment-row');
  await screen.findByTestId('attachment-row-check');
  fireEvent.click(screen.getByRole('tab', { name: '담당자 답변' }));
  let answer!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  afterPublish = () => held.then((response) => response.clone());
  fireEvent.click(publish());
  await waitFor(() => expect(publishes).toBe(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(publish()).toBeDisabled();
  expect(screen.getByRole('tab', { name: '내부 코멘트' })).toBeInTheDocument();
  expect(screen.getByTestId('attachment-row') === file).toBe(true);
  answer(ALLOW());
  await waitFor(() => expect(publish()).toBeEnabled());
  expect(screen.getByTestId('attachment-row') === file).toBe(true);
  expect(file).toHaveTextContent('업로드 완료');
  expect(editor).toHaveValue(TEXT);
});

it('offers the failed check again beside Publish, also in the preview and after a refused write', async () => {
  const editor = await write();
  await waitFor(() => expect(publish()).toBeEnabled());
  afterPublish = () => problem(503, 'internal.unexpected');
  fireEvent.click(publish());
  expect(await screen.findByText('분류 권한을 확인하지 못했습니다')).toBeInTheDocument();
  expect(publish()).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
  const preview = within(await screen.findByRole('dialog'));
  expect(preview.getByRole('button', { name: '답변 공개' })).toBeDisabled();
  check = ALLOW;
  const before = asked();
  fireEvent.click(preview.getByRole('button', { name: '다시 확인' }));
  await waitFor(() => expect(preview.getByRole('button', { name: '답변 공개' })).toBeEnabled());
  expect(preview.queryByRole('button', { name: '다시 확인' })).toBeNull();
  expect(asked()).toBe(before + 1);
  expect(editor).toHaveValue(TEXT);
});

it('arms Publish by one press beside it after a refused write whose check failed', async () => {
  const editor = await write();
  await waitFor(() => expect(publish()).toBeEnabled());
  afterPublish = () => problem(503, 'internal.unexpected');
  fireEvent.click(publish());
  const again = await screen.findByRole('button', { name: '다시 확인' });
  expect(publish()).toBeDisabled();
  check = ALLOW;
  const before = asked();
  fireEvent.click(again);
  await waitFor(() => expect(publish()).toBeEnabled());
  expect(asked()).toBe(before + 1);
  expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
  expect(screen.getAllByTestId('draft-editor')[0]).toBe(editor);
  expect(editor).toHaveValue(TEXT);
});
