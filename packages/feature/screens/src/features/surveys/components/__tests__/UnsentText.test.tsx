// Unsent text of the survey forms (#4801): closing the form or leaving the page asks first; a sent or withdrawn text asks nothing.
import type { OutcomeFollowUpReadDto, SurveyResultDto } from '@ap/feature-shared';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { S1 } from '../../__tests__/surveys-seam-fixtures';
import { surveyKeys } from '../../hooks/useSurveys';
import { CreateSurveyDialog } from '../create/CreateSurveyDialog';
import { RespondSurveyScreen } from '../participation/SurveyParticipationScreens';
import { OutcomeFollowUpReview } from '../results/OutcomeFollowUpReview';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', QUESTION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEXT = '보내지 않은 글';
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const answer = (name: '계속 작성' | '버리기') => fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notify: () => 'notice',
  dismiss: vi.fn(),
  useHere: () => `/surveys/${ID}`,
};
let client: QueryClient;
let respond: (path: string, method: string) => Response;
const mount = (element: React.ReactElement) => render(
  <QueryClientProvider client={client}><HostSeamProvider value={seam}>{element}</HostSeamProvider></QueryClientProvider>,
);
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  retireRefusedAnswers(client);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    respond(new URL(String(input), 'http://localhost').pathname, init?.method ?? 'GET')));
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

describe('creating a survey', () => {
  const title = () => screen.getByRole('textbox', { name: '제목' });
  async function open() {
    respond = path => json(path.endsWith('/scope') ? { scope: { kind: 'all' } } : { items: [], total: 0, page: { has_more: false } });
    client.setQueryData(['permission-scope', 'survey.manage'], { scope: { kind: 'all' } });
    const onClose = vi.fn();
    function Owner() {
      const [shown, setShown] = React.useState(true);
      return shown ? <CreateSurveyDialog open onClose={() => { onClose(); setShown(false); }} onCreated={vi.fn()} /> : null;
    }
    mount(<Owner />);
    await screen.findByRole('textbox', { name: '제목' });
    return onClose;
  }

  it.each(['취소', '닫기'])('asks before «%s»', async close => {
    const onClose = await open();
    fireEvent.change(title(), { target: { value: TEXT } });
    press(close);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(title()).toHaveValue(TEXT);
    expect(onClose).not.toHaveBeenCalled();
    press(close);
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });

  it('asks before the page goes away, for the description as well', async () => {
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: /설명/ }), { target: { value: TEXT } });
    expect(reloadAsks()).toBe(true);
  });

  it('asks nothing when nothing is typed', async () => {
    const onClose = await open();
    fireEvent.change(title(), { target: { value: TEXT } });
    fireEvent.change(title(), { target: { value: '' } });
    expect(reloadAsks()).toBe(false);
    press('취소');
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('answering a survey', () => {
  const form = {
    survey: { id: ID, title: '사용성 진단', type: 'discovery', identity_protected: true, description: null },
    questions: [{
      id: QUESTION_ID, kind: 'text', prompt: '사용 경험을 적어주세요.', is_required: true, sort_order: 0, options: null, rating_min: null, rating_max: null,
      rating_low_label: null, rating_high_label: null, branch_parent_question_id: null, branch_trigger_option_key: null,
    }],
  };
  let formAnswer: () => Response, sendAnswer: () => Response;
  async function open() {
    formAnswer = () => json(form);
    sendAnswer = () => json({ id: QUESTION_ID, survey_id: ID, submitted_at: '2026-07-21T00:00:00.000Z', identity_protected: true }, 201);
    respond = (path, method) => method === 'POST' ? sendAnswer() : path === `/surveys/${ID}/form` ? formAnswer() : json({ items: [], page: { has_more: false } });
    mount(<RespondSurveyScreen surveyId={ID} />);
    return screen.findByRole('textbox');
  }
  const type = (value = TEXT) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  const reread = (next: () => Response) => act(async () => {
    formAnswer = next;
    await client.refetchQueries({ queryKey: surveyKeys.respondentForm(ID) });
    await new Promise(resolve => setTimeout(resolve, 5));
  });

  it('asks before the page goes away, and only while something is written', async () => {
    await open();
    expect(reloadAsks()).toBe(false);
    type();
    expect(reloadAsks()).toBe(true);
    type('  ');
    expect(reloadAsks()).toBe(false);
  });

  it('asks nothing after it was sent', async () => {
    await open();
    type();
    press('제출');
    await screen.findByTestId('survey-response-success');
    expect(reloadAsks()).toBe(false);
  });

  it('keeps the text and still asks when the send failed', async () => {
    await open();
    type();
    sendAnswer = () => json({ code: 'internal.unexpected', message: 'x' }, 500);
    press('제출');
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox')).toHaveValue(TEXT);
    expect(reloadAsks()).toBe(true);
  });

  it.each([
    ['conflict.survey_not_open', '이 설문은 현재 응답을 받을 수 없습니다.'],
    ['conflict.survey_response_already_submitted', '이 설문에는 이미 응답을 제출했습니다.'],
  ] as const)('keeps the answers readable, blocks submit and still asks on 409 %s, until a refused read withdraws it', async (code, message) => {
    await open();
    type();
    sendAnswer = () => json({ code, message: 'x' }, 409);
    press('제출');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    expect(screen.getByRole('textbox')).toHaveValue(TEXT);
    expect(screen.getByRole('textbox')).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '제출' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('link', { name: '설문 참여로 돌아가기' })).toHaveAttribute('href', '/surveys/participate');
    expect(reloadAsks()).toBe(true);

    // A later refused READ still withdraws the form as before.
    await reread(() => json({ code, message: 'x' }, 409));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it.each([[503, 'internal.unexpected'], [401, 'auth.session_invalid']])('keeps the form and the text when a re-read fails with %d', async (status, code) => {
    const field = await open();
    type();
    await reread(() => json({ code, message: 'x' }, status));
    expect(screen.getByRole('textbox')).toBe(field);
    expect(field).toHaveValue(TEXT);
    expect(reloadAsks()).toBe(true);
    expect(screen.getByText(/최신 내용을 불러오지 못했습니다/)).toBeVisible();
  });

  it('tells a failed re-read inside the card, and gives the card the focus once it is read again', async () => {
    await open();
    await reread(() => json({ code: 'internal.unexpected', message: 'x' }, 503));
    const card = screen.getByTestId('survey-respondent-form');
    expect(card.firstElementChild).toBe(screen.getByRole('alert'));
    formAnswer = () => json(form);
    const retry = screen.getByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(card).toHaveFocus();
  });

  it('leaves no old error on the empty form that comes back after a refusal', async () => {
    await open();
    press('제출');
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    await reread(() => json({ code: 'permission.denied', message: 'x' }, 403));
    await reread(() => json(form));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryAllByRole('alert')).toEqual([]);
  });

  it.each([[403, 'permission.denied'], [404, 'not_found.record'], [409, 'conflict.survey_not_open']])('withdraws the form and the text when a re-read is refused with %d', async (status, code) => {
    await open();
    type();
    await reread(() => json({ code, message: 'x' }, status));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(reloadAsks()).toBe(false);
    // A later failure in passing does not bring the refused form back, and a new answer starts empty.
    await reread(() => json({ code: 'internal.unexpected', message: 'x' }, 503));
    expect(screen.queryByRole('textbox')).toBeNull();
    await reread(() => json(form));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(reloadAsks()).toBe(false);
  });
});

describe('the reason of a follow-up decision', () => {
  const read = {
    classifiable: true, personal_access: true,
    items: [{
      response_id: ID, response_number: 4, submitted_at: '2026-09-21T00:00:00.000Z', low_answers: [], resolution: 'open', finding: null, decision: null,
      next_actions: [{ id: 'mark_no_follow_up', availability: 'allowed' }],
    }],
  } as unknown as OutcomeFollowUpReadDto;
  const review = (followUpRead: OutcomeFollowUpReadDto) => (
    <QueryClientProvider client={client}><HostSeamProvider value={seam}>
      <OutcomeFollowUpReview followUpRead={followUpRead} results={{ questions: [] } as unknown as SurveyResultDto} survey={{ ...S1, type: 'outcome', status: 'closed' } as never}
        renderDetail={parts => <section>{parts.body}</section>} />
    </HostSeamProvider></QueryClientProvider>
  );
  function open() {
    const view = render(review(read));
    press('후속 조치 없음…');
    return view;
  }
  const reason = () => screen.getByRole('textbox', { name: '사유' });
  const type = (value = TEXT) => fireEvent.change(reason(), { target: { value } });

  it.each(['취소', '닫기'])('asks before «%s»', async close => {
    open();
    type();
    press(close);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason()).toHaveValue(TEXT);
    press(close);
    answer('버리기');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('asks before the page goes away, and nothing when it is empty', async () => {
    open();
    expect(reloadAsks()).toBe(false);
    type();
    expect(reloadAsks()).toBe(true);
    type('');
    press('취소');
    expect(asking()).toBeNull();
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it.each([201, 500])('after the send answers %d, only a failure still asks', async status => {
    respond = () => status === 500 ? json({ code: 'internal.unexpected', message: 'x' }, 500) : json({ response_id: ID, resolution: 'no_follow_up', updated_at: '2026-09-21T00:00:00.000Z' });
    open();
    type();
    press('후속 조치 없음');
    if (status === 500) {
      await screen.findByRole('alert');
      expect(reason()).toHaveValue(TEXT);
      expect(reloadAsks()).toBe(true);
    } else {
      await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
      expect(reloadAsks()).toBe(false);
    }
  });

  it('asks nothing after the reader lost the access', async () => {
    const view = open();
    type();
    press('취소');
    view.rerender(review({ ...read, personal_access: false } as OutcomeFollowUpReadDto));
    await waitFor(() => expect(asking()).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it.each([
    ['action_no_longer_available', '이 응답은 더 이상 후속 조치 대상이 아닙니다.', 'open'],
    ['recovery_item_resolved', '이미 처리된 응답입니다.', 'no_follow_up'],
  ] as const)('keeps a written reason visible, blocks submit and asks once when 409 %s refetch removes the action', async (failureCode, expectedNotice, nextResolution) => {
    respond = () => json({ code: 'conflict.stale_write', message: 'x', detail: { failure_code: failureCode } }, 409);
    const view = open();
    type();
    press('후속 조치 없음');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(expectedNotice));

    // Refetch returns the updated item where the action is no longer allowed.
    const updated = {
      classifiable: true, personal_access: true,
      items: [{
        response_id: ID, response_number: 4, submitted_at: '2026-09-21T00:00:00.000Z', low_answers: [], resolution: nextResolution, finding: null, decision: null,
        next_actions: [{ id: 'mark_no_follow_up', availability: 'blocked' }],
      }],
    } as unknown as OutcomeFollowUpReadDto;
    view.rerender(review(updated));

    expect(reason()).toHaveValue(TEXT);
    expect(screen.getByRole('alert')).toHaveTextContent(expectedNotice);
    expect(screen.getByRole('button', { name: '후속 조치 없음' })).toBeDisabled();
    expect(reloadAsks()).toBe(true);

    press('취소');
    expect(asking()).toBeVisible();
    answer('버리기');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('closes an empty decision editor when refetch removes the action', async () => {
    const view = open();
    const updated = {
      classifiable: true, personal_access: true,
      items: [{
        response_id: ID, response_number: 4, submitted_at: '2026-09-21T00:00:00.000Z', low_answers: [], resolution: 'open', finding: null, decision: null,
        next_actions: [{ id: 'mark_no_follow_up', availability: 'blocked' }],
      }],
    } as unknown as OutcomeFollowUpReadDto;
    view.rerender(review(updated));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(asking()).toBeNull();
  });
});
