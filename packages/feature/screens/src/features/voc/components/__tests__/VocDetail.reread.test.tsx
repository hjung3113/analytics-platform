// A re-read that fails while a VOC detail is on screen must not take a half-written text away (#4757). Every case runs on the
// real query client: TanStack Query reports `isError` with `data` still present in that state.
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TipTap does not run in jsdom: a textarea holds the text of the document the composer controls.
vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ surface, value, onChange }: { surface: string; value?: Doc | null; onChange?: (doc: Doc) => void }) =>
      React.createElement('textarea', {
        'data-testid': `editor-${surface}`,
        value: textOf(value),
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as Doc),
      }),
  };
});

import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { vocDetailKey } from '../../../../lib/cross-system/vocReadState';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { useVocDetailParts } from '../detail/useVocDetailParts';
import { VocReadingPane } from '../public/VocReadingPane';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';

const VOC_ID = '11111111-1111-4111-8111-111111111111';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
const LOAD_ERROR = '데이터를 불러오지 못했습니다.';
const REREAD_ERROR = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';
const TITLE = '로그인이 안 됩니다';

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const BASE = {
  id: VOC_ID,
  display_id: 'VOC-0042',
  title: TITLE,
  reporter_facing_status: 'reviewing',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  description_rich_content: doc('본문'),
  attachments: [],
};
const ENVELOPE = {
  ...BASE,
  primary_managed_system_id: MS,
  analytics_area_id: null,
  reporter_id: ME,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  triage_state: 'triaged',
  source_context: 'direct_use',
  similar_count: 0,
  similar: { items: [] },
  next_actions: [],
  next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachment_count: 0,
} as unknown as VocDetailEnvelope;
const PUBLIC_VIEW = { ...BASE, managed_system: { id: MS, name: '플랫폼' }, mine: true, entries: [] };
const SUMMARY = {
  id: VOC_ID,
  display_id: 'VOC-0042',
  primary_managed_system_id: MS,
  reporter_facing_status: 'received',
  created_at: '2026-07-20T00:00:00.000Z',
  permission_decisions: { _self: { state: 'denied' } },
};
const SESSION = {
  actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'admin' },
  workspace_id: MS,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Answer = () => Response;
const failWith = (status: number, code = 'internal.unexpected'): Answer => () => json({ code, message: 'boom' }, status);
const networkError: Answer = () => {
  throw new TypeError('Failed to fetch');
};
const TRANSIENT: [string, Answer][] = [
  ['503', failWith(503)],
  ['429', failWith(429, 'rate_limited.actor')],
  ['a network error', networkError],
];
const REFUSED: [string, Answer][] = [
  ['403', failWith(403, 'permission.denied')],
  ['404', failWith(404, 'not_found.record')],
];
/** About the session, not about the record: only the host ends a session (CPBR-24), so the content waits for its check. */
const SESSION_401: [string, Answer] = ['401', failWith(401, 'auth.session_invalid')];
const KEPT = [...TRANSIENT, SESSION_401];

type Read = 'detail' | 'me' | 'public';
const keyOf = (read: Read): readonly unknown[] =>
  read === 'detail' ? vocDetailKey(client, VOC_ID) : read === 'me' ? ['me'] : ['voc-public', VOC_ID];
let answers: Record<Read, Answer>;
let client: QueryClient;

beforeEach(() => {
  answers = { detail: () => json(ENVELOPE), me: () => json(SESSION), public: () => json(PUBLIC_VIEW) };
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/me') return answers.me();
    if (path === `/vocs/${VOC_ID}`) return answers.detail();
    if (path === `/vocs/public/${VOC_ID}`) return answers.public();
    if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
    if (path.startsWith(`/vocs/${VOC_ID}/conversation`)) return json({ items: [], page: { has_more: false } });
    if (path === '/actors?workspace=current') return json({ actors: [] });
    return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  }));
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

/** The host drawer's form of the operator detail: the declared regions, not the standalone body. */
function OperatorRegions() {
  const parts = useVocDetailParts({ vocId: VOC_ID, onClose: () => undefined });
  return <div>{parts.renderRegions?.(({ notice: shown, regions, footer }) => (
    <>{shown}<div data-testid="drawer-scroll">{regions.body}{regions.activity}</div>{footer}</>
  )) ?? parts.body}</div>;
}

const SURFACES: Record<string, { element: React.ReactElement; editors: string[] }> = {
  'reporter detail': { element: <ReporterVocDetail vocId={VOC_ID} />, editors: ['reporter-reply'] },
  'reading pane': { element: <VocReadingPane vocId={VOC_ID} />, editors: ['reporter-reply'] },
  'operator panel': {
    element: <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />,
    editors: ['reporter-reply', 'public-update', 'internal-comment'],
  },
  'operator regions': { element: <OperatorRegions />, editors: ['reporter-reply', 'public-update', 'internal-comment'] },
};

// No router here: the detail only links and reads the search.
let title: string | null = null;
const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: (next) => {
    title = next;
  },
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/vocs',
};
function surfaceOf(name: string) {
  const surface = SURFACES[name];
  if (surface === undefined) throw new Error(`unknown surface: ${name}`);
  return surface;
}
const mount = (element: React.ReactElement) =>
  render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{element}</HostSeamProvider>
    </QueryClientProvider>,
  );

/** Opens a detail and leaves unsent text in each of its fields, with focus in the last one typed into. */
async function openWithDraft(surface: string) {
  const { element, editors } = surfaceOf(surface);
  mount(element);
  const fields: HTMLTextAreaElement[] = [];
  for (const editor of editors) {
    const field = await screen.findByTestId<HTMLTextAreaElement>(`editor-${editor}`);
    fireEvent.change(field, { target: { value: `쓰던 글 ${editor}` } });
    fields.push(field);
  }
  // Only the field of the selected composer tab can take focus.
  const focused = fields.find((field) => field.closest('[hidden]') === null);
  if (focused === undefined) throw new Error('one visible field expected');
  focused.focus();
  expect(focused).toHaveFocus();
  const expectKept = () => {
    editors.forEach((editor, index) => {
      expect(screen.getByTestId(`editor-${editor}`)).toBe(fields[index]);
      expect(fields[index]).toHaveValue(`쓰던 글 ${editor}`);
    });
    expect(focused).toHaveFocus();
  };
  return { expectKept };
}

async function reread(read: Read, answer: Answer) {
  answers[read] = answer;
  await act(async () => {
    await client.refetchQueries({ queryKey: keyOf(read), exact: true });
    // The query client tells its observers in a later task: without this the assertions would read the screen before the answer.
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}
const notice = () => screen.queryAllByRole('alert').find((alert) => alert.textContent?.includes(REREAD_ERROR));
function readAgain() {
  const shown = notice();
  if (shown === undefined) throw new Error('the failure notice is expected');
  fireEvent.click(within(shown).getByRole('button', { name: '다시 시도' }));
}
const expectWithdrawn = () => {
  expect(screen.queryByTestId(/^editor-/)).toBeNull();
  expect(document.body.textContent).not.toContain(TITLE);
};

describe('a re-read that fails while the detail is on screen', () => {
  it('says in one alert that the latest did not load and what is shown stays, with the retry in it', async () => {
    mount(<ReporterVocDetail vocId={VOC_ID} />);
    await screen.findByTestId('editor-reporter-reply');
    await reread('detail', failWith(503));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(REREAD_ERROR)).toBeVisible();
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  const detailCases = Object.keys(SURFACES).flatMap((surface) => KEPT.map(([name, answer]) => ({ surface, name, answer })));
  it.each(detailCases)('$surface: $name keeps the fields, text and focus, says so, and reads again', async ({ surface, answer }) => {
    const { expectKept } = await openWithDraft(surface);
    await reread('detail', answer);
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());

    answers.detail = () => json(ENVELOPE);
    readAgain();
    await waitFor(() => expect(notice()).toBeUndefined());
    expectKept();
  });

  const meCases = ['reporter detail', 'reading pane'].flatMap((surface) =>
    [{ name: '503', answer: failWith(503) }, { name: '401', answer: SESSION_401[1] }].map((failure) => ({ surface, ...failure })));
  it.each(meCases)('$surface: $name on the session read keeps the field, says so, and reads again', async ({ surface, answer }) => {
    const { expectKept } = await openWithDraft(surface);
    await reread('me', answer);
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());
    answers.me = () => json(SESSION);
    readAgain();
    await waitFor(() => expect(notice()).toBeUndefined());
    expectKept();
  });

  it.each(KEPT)('reading pane: %s on the public projection keeps the reporter detail', async (_name, answer) => {
    const { expectKept } = await openWithDraft('reading pane');
    await reread('public', answer);
    expect(client.getQueryState(keyOf('public'))?.status).toBe('error');
    expectKept();
  });

  it('reading pane: 503 on the public projection alone shows one notice, keeps draft/focus, and retries only public', async () => {
    const { expectKept } = await openWithDraft('reading pane');
    await reread('public', failWith(503));
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(screen.getAllByRole('alert').filter((a) => a.textContent?.includes(REREAD_ERROR))).toHaveLength(1);

    const asked: Read[] = [];
    answers.public = () => { asked.push('public'); return json(PUBLIC_VIEW); };
    answers.detail = () => { asked.push('detail'); return json(ENVELOPE); };
    answers.me = () => { asked.push('me'); return json(SESSION); };
    readAgain();
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(asked).toEqual(['public']);
    expectKept();
  });

  it('reading pane: 503 on both public projection and detail shows one notice and retries only those two', async () => {
    const { expectKept } = await openWithDraft('reading pane');
    await reread('public', failWith(503));
    await reread('detail', failWith(503));
    expectKept();
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(screen.getAllByRole('alert').filter((a) => a.textContent?.includes(REREAD_ERROR))).toHaveLength(1);

    const asked: Read[] = [];
    answers.public = () => { asked.push('public'); return json(PUBLIC_VIEW); };
    answers.detail = () => { asked.push('detail'); return json(ENVELOPE); };
    answers.me = () => { asked.push('me'); return json(SESSION); };
    readAgain();
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(asked.sort()).toEqual(['detail', 'public']);
    expectKept();
  });

  it.each(KEPT)("reading pane: another reporter's VOC stays readable after %s and the failure is announced", async (_name, answer) => {
    answers.public = () => json({ ...PUBLIC_VIEW, mine: false });
    mount(<VocReadingPane vocId={VOC_ID} />);
    const heading = await screen.findByRole('heading', { name: TITLE });
    await reread('public', answer);
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(screen.getByRole('heading', { name: TITLE })).toBe(heading);
  });

  // A sticky line leaves the view with its parent box, so that box has to hold everything a person can scroll to.
  it.each(['reporter detail', 'reading pane', 'operator panel'])('%s: the notice shares one box with the field', async (surface) => {
    await openWithDraft(surface);
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(notice()?.parentElement).toContainElement(screen.getByTestId('editor-reporter-reply'));
  });

  it("reading pane: the notice shares one box with all of another reporter's VOC", async () => {
    answers.public = () => json({ ...PUBLIC_VIEW, mine: false });
    mount(<VocReadingPane vocId={VOC_ID} />);
    await screen.findByRole('heading', { name: TITLE });
    await reread('public', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(notice()?.parentElement).toBe(screen.getByTestId('public-voc-detail'));
  });

  it('operator regions: the notice is handed to the host apart from the regions that scroll', async () => {
    await openWithDraft('operator regions');
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(screen.getByTestId('drawer-scroll')).not.toContainElement(notice() ?? null);
  });

  it('operator panel: closing still asks first while the unsent text is kept', async () => {
    const onClose = vi.fn();
    mount(<VocDetailPanel vocId={VOC_ID} onClose={onClose} />);
    fireEvent.change(await screen.findByTestId('editor-public-update'), { target: { value: '쓰던 글' } });
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a re-read that is refused', () => {
  const cases = Object.keys(SURFACES).flatMap((surface) => REFUSED.map(([name, answer]) => ({ surface, name, answer })));
  it.each(cases)('$surface: $name withdraws the content and the fields, also when the next read fails', async ({ surface, answer }) => {
    await openWithDraft(surface);
    await reread('detail', answer);
    await waitFor(expectWithdrawn);
    // The last readable answer is still in the cache: a transient failure after the refusal must not bring it back.
    await reread('detail', failWith(503));
    expectWithdrawn();
    await reread('detail', () => json(ENVELOPE));
    expect(await screen.findByTestId('editor-reporter-reply')).toHaveValue('');
  });

  it.each(['reporter detail', 'reading pane'])('%s: a session read refused with 403 withdraws the content', async (surface) => {
    await openWithDraft(surface);
    await reread('me', failWith(403, 'permission.denied'));
    await waitFor(expectWithdrawn);
  });

  it.each(REFUSED)('reading pane: %s on the public projection withdraws the reporter detail', async (_name, answer) => {
    await openWithDraft('reading pane');
    await reread('public', answer);
    await waitFor(expectWithdrawn);
  });

  it.each(['reporter detail', 'reading pane'])('%s: a summary answer, or the VOC of someone else, reads as not found', async (surface) => {
    await openWithDraft(surface);
    await reread('detail', () => json(SUMMARY));
    expect(await screen.findByText('VOC를 찾을 수 없습니다')).toBeTruthy();
    expectWithdrawn();
    await reread('detail', () => json({ ...ENVELOPE, reporter_id: MS }));
    expect(screen.getByText('VOC를 찾을 수 없습니다')).toBeTruthy();
    expectWithdrawn();
  });
});

/** `useVocDetail` reads twice at most, a second apart. */
const slow = { timeout: 5000 };

describe('a refusal belongs to the answer, not to the mount', () => {
  const lastWord = async () => {
    await waitFor(() => expect(screen.queryByLabelText('VOC 상세 불러오는 중')).toBeNull(), slow);
    expect(document.body.textContent).toMatch(/데이터를 불러오지 못했습니다|VOC를 찾을 수 없습니다/);
    expectWithdrawn();
  };
  const reads = [
    ...Object.keys(SURFACES).map((surface) => ({ surface, read: 'detail' as Read, refusal: failWith(403, 'permission.denied') })),
    { surface: 'reading pane', read: 'public' as Read, refusal: failWith(403, 'permission.denied') },
  ];

  it.each(reads)('$surface: a refused $read read, a 503 and a new mount do not bring it back', async ({ surface, read, refusal }) => {
    const { element } = surfaceOf(surface);
    const first = mount(element);
    await screen.findByTestId('editor-reporter-reply');
    await reread(read, refusal);
    await reread(read, failWith(503));
    first.unmount();
    mount(element);
    await lastWord();
  });

  it.each(reads)('$surface: a mount after a refused $read read says so', async ({ surface, read, refusal }) => {
    const { element } = surfaceOf(surface);
    const first = mount(element);
    await screen.findByTestId('editor-reporter-reply');
    await reread(read, refusal);
    first.unmount();
    mount(element);
    await lastWord();
  });

  it.each(Object.keys(SURFACES))('%s: a refusal is the answer of its read and is not asked again', async (surface) => {
    await openWithDraft(surface);
    let asked = 0;
    await reread('detail', () => {
      asked += 1;
      return asked === 1 ? json({ code: 'permission.denied', message: 'no' }, 403) : json({ code: 'internal.unexpected', message: 'boom' }, 503);
    });
    expectWithdrawn();
    expect(asked).toBe(1);
  });

  it.each(Object.keys(SURFACES))('%s: a 401 keeps the content and is not asked again either', async (surface) => {
    const { expectKept } = await openWithDraft(surface);
    const asked = vi.fn(SESSION_401[1]);
    await reread('detail', asked);
    expectKept();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it.each(Object.keys(SURFACES))('%s: a refusal another reader took while it was closed counts', async (surface) => {
    const { element } = surfaceOf(surface);
    const first = mount(element);
    await screen.findByTestId('editor-reporter-reply');
    first.unmount();
    const OtherReader = () => <p>{useVocDetail(VOC_ID).status}</p>;
    const other = mount(<OtherReader />);
    await reread('detail', failWith(403, 'permission.denied'));
    await reread('detail', failWith(503));
    other.unmount();
    mount(element);
    await lastWord();
  });
});

describe('the retry of the notice', () => {
  const FOREIGN = "another reporter's VOC";
  const container = () => {
    const box = (screen.queryByTestId('editor-reporter-reply') ?? screen.getByText('본문', { selector: 'p' })).closest('[tabindex="-1"]');
    return box ?? document.querySelector('[tabindex="-1"]');
  };
  const failed = async (surface: string) => {
    const read: Read = surface === FOREIGN ? 'public' : 'detail';
    if (surface === FOREIGN) {
      answers.public = () => json({ ...PUBLIC_VIEW, mine: false });
      mount(<VocReadingPane vocId={VOC_ID} />);
      await screen.findByRole('heading', { name: TITLE });
    } else await openWithDraft(surface);
    await reread(read, failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    return read;
  };
  const retryButton = () => within(notice() as HTMLElement).getByRole('button', { name: '다시 시도' });
  const good = (read: Read): Answer => read === 'public' ? () => json({ ...PUBLIC_VIEW, mine: false }) : () => json(ENVELOPE);

  it.each([...Object.keys(SURFACES), FOREIGN])('%s: gives its focus to the detail when the read succeeds', async (surface) => {
    const read = await failed(surface);
    retryButton().focus();
    answers[read] = good(read);
    fireEvent.click(retryButton());
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(document.body).not.toHaveFocus();
    expect(container()).toHaveFocus();
  });

  it('gives its focus to the summary when only that may be read', async () => {
    answers.detail = () => json(SUMMARY);
    mount(<OperatorRegions />);
    await waitFor(() => expect(screen.queryByLabelText('VOC 상세 불러오는 중')).toBeNull());
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    retryButton().focus();
    answers.detail = () => json(SUMMARY);
    fireEvent.click(retryButton());
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(document.querySelector('[tabindex="-1"]')).toHaveFocus();
  });

  it('is busy but keeps the focus while it runs, asks once, and announces a second failure', async () => {
    await failed('reporter detail');
    const button = retryButton();
    const said = within(notice() as HTMLElement).getByText(REREAD_ERROR);
    button.focus();
    let answer: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => { answer = resolve; });
    const asked = vi.fn(() => held as unknown as Response);
    answers.detail = asked;
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(asked).toHaveBeenCalledTimes(1);

    answers.detail = failWith(503);
    await act(async () => answer(json({ code: 'internal.unexpected', message: 'boom' }, 503)));
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'), slow);
    expect(button).toHaveFocus();
    // A live region speaks when its content changes: the same words are said again by a new element.
    expect(within(notice() as HTMLElement).getByText(REREAD_ERROR)).not.toBe(said);
  });
});

describe('the document title', () => {
  it('keeps the VOC name with the content and drops it with a refusal', async () => {
    mount(<OperatorRegions />);
    await waitFor(() => expect(title).toBe(`VOC-0042 · ${TITLE}`));
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(title).toBe(`VOC-0042 · ${TITLE}`);
    await reread('detail', failWith(403, 'permission.denied'));
    expectWithdrawn();
    expect(title).toBeNull();
  });
});

describe('a first read that fails, with nothing on screen', () => {
  it.each(Object.keys(SURFACES))('%s: shows the failure in place of the detail', async (surface) => {
    answers.detail = failWith(503);
    mount(surfaceOf(surface).element);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(notice()).toBeUndefined();
    expectWithdrawn();
  });

  const retryOf = async () => {
    const alert = (await screen.findByText(LOAD_ERROR, {}, slow)).closest('[role="alert"]');
    return within(alert as HTMLElement).getByRole('button', { name: '다시 시도' });
  };
  const good: Record<Read, Answer> = { detail: () => json(ENVELOPE), me: () => json(SESSION), public: () => json(PUBLIC_VIEW) };
  const failures: { surface: string; reads: Read[] }[] = [
    { surface: 'reporter detail', reads: ['detail'] },
    { surface: 'reporter detail', reads: ['me'] },
    { surface: 'reporter detail', reads: ['detail', 'me'] },
    { surface: 'reading pane', reads: ['public'] },
    { surface: 'reading pane', reads: ['me'] },
  ];
  it.each(failures)('$surface: reads $reads again, busy meanwhile, and gives its focus to the region around it', async ({ surface, reads }) => {
    for (const read of reads) answers[read] = failWith(503);
    mount(<div tabIndex={-1} data-testid="region">{surfaceOf(surface).element}</div>);
    const button = await retryOf();
    button.focus();

    const release: (() => void)[] = [];
    const asked = vi.fn();
    for (const read of reads) {
      answers[read] = () => {
        asked(read);
        return new Promise<Response>((resolve) => { release.push(() => resolve(good[read]())); }) as unknown as Response;
      };
    }
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(reads.length));
    expect(asked.mock.calls.map(([read]) => read as Read).sort()).toEqual([...reads].sort());

    await act(async () => { for (const answer of release) answer(); });
    expect(await screen.findByTestId('editor-reporter-reply')).toBeTruthy();
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
    expect(screen.getByTestId('region')).toHaveFocus();
  });

  it('is ready again and announced again after a second failure, and a refusal then reads as not found', async () => {
    answers.public = failWith(503);
    mount(<VocReadingPane vocId={VOC_ID} />);
    const button = await retryOf();
    const said = screen.getByText(LOAD_ERROR);
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'), slow);
    expect(screen.getByText(LOAD_ERROR)).not.toBe(said);
    answers.public = failWith(404, 'not_found.record');
    fireEvent.click(button);
    expect(await screen.findByText('VOC를 찾을 수 없습니다')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
});

describe('the surface under the notice', () => {
  // The notice is opaque, so it has the colour of what it stands on: the full page is the canvas, the pane a white surface.
  it.each([
    ['page', 'bg-surface-canvas', 'bg-surface-card'],
    ['embedded', 'bg-surface-card', 'bg-surface-canvas'],
  ] as const)('%s, own and foreign: %s', async (variant, own, other) => {
    for (const mine of [true, false]) {
      answers.public = () => json({ ...PUBLIC_VIEW, mine });
      answers.detail = () => json(ENVELOPE);
      const { unmount } = mount(<VocReadingPane vocId={VOC_ID} variant={variant} />);
      await screen.findByRole('heading', { name: TITLE });
      await reread(mine ? 'detail' : 'public', failWith(503));
      await waitFor(() => expect(notice()).toBeTruthy());
      expect(notice()).toHaveClass('sticky', own);
      expect(notice()).not.toHaveClass(other);
      unmount();
      client.clear();
    }
  });

  it('operator panel: stays the card', async () => {
    mount(surfaceOf('operator panel').element);
    await screen.findByTestId('editor-reporter-reply');
    await reread('detail', failWith(503));
    await waitFor(() => expect(notice()).toHaveClass('bg-surface-card'));
  });
});
