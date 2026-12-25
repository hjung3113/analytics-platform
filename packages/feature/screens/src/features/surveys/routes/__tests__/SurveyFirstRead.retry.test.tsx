// The first read of a survey screen failed: «다시 시도» stays in place with the focus while it reads again (#4801), as on the triage screen (#4782).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { SURVEY_PARTICIPATION_COPY } from '../../../../lib/copy/survey-participation';
import { S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { RespondSurveyScreen } from '../../components/participation/SurveyParticipationScreens';
import { SurveyBuilderScreen } from '../SurveyBuilderScreen';
import { SurveyFollowUpScreen } from '../SurveyFollowUpScreen';
import { SurveyResultsScreen } from '../SurveyResultsScreen';

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
};
const failure = () => new Response(JSON.stringify({ code: 'internal.unexpected', message: 'x' }), { status: 503, headers: { 'content-type': 'application/json' } });
const PATHS = { survey: `/surveys/${S1.id}`, permission: '/me/permissions/check', session: '/me', form: `/surveys/${S1.id}/form` };
const screens: [string, ReactElement][] = [
  ['builder', <SurveyBuilderScreen key="b" surveyId={S1.id} onBack={() => {}} />],
  ['results', <SurveyResultsScreen key="r" surveyId={S1.id} />],
  ['follow-up', <SurveyFollowUpScreen key="f" surveyId={S1.id} />],
];

let client: QueryClient;
let read: keyof typeof PATHS;
/** What the failing read answers: `null` = the real answer. */
let reply: (() => Response | Promise<Response>) | null;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });
  installSurveysFetch();
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    reply !== null && new URL(String(input), 'http://localhost').pathname === PATHS[read] ? reply() : base(input, init)));
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

describe.each(screens)('%s', (_name, element) => {
  it.each(['survey', 'permission', 'session'] as const)('keeps the button and its focus while the %s is read again', async failing => {
    read = failing;
    reply = failure;
    render(<QueryClientProvider client={client}><HostSeamProvider value={seam}>{element}</HostSeamProvider></QueryClientProvider>);
    const button = await screen.findByRole('button', { name: '다시 시도' }, { timeout: 5000 });
    const told = screen.getByText('잠시 후 다시 시도해 주세요.');
    button.focus();

    const answers: ((response: Response) => void)[] = [];
    reply = () => new Promise(resolve => { answers.push(resolve); });
    fireEvent.click(button);
    await waitFor(() => expect(answers).toHaveLength(1));
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
    // A second press does not ask again.
    fireEvent.click(button);
    expect(answers).toHaveLength(1);

    // A further failure is announced with new text beside the same button.
    reply = failure;
    await act(async () => { answers[0]?.(failure()); });
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'), { timeout: 5000 });
    expect(button).toHaveFocus();
    expect(told).not.toBeInTheDocument();
    expect(screen.getByText('잠시 후 다시 시도해 주세요.')).toBeInTheDocument();

    reply = null;
    fireEvent.click(button);
    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(screen.queryByText('잠시 후 다시 시도해 주세요.')).toBeNull();
  }, 15000);
});

describe('respond', () => {
  const FORM = { survey: { id: S1.id, title: '사용성 진단', type: 'discovery', identity_protected: true, description: null }, questions: [] };
  const refusal = (status: number, code: string) => () => new Response(JSON.stringify({ code, message: 'x' }), { status, headers: { 'content-type': 'application/json' } });
  const open = (first: () => Response) => {
    read = 'form';
    reply = first;
    render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><RespondSurveyScreen surveyId={S1.id} /></HostSeamProvider></QueryClientProvider>);
  };

  it('keeps the button and its focus while the form is read again', async () => {
    open(failure);
    const button = await screen.findByRole('button', { name: '다시 시도' });
    button.focus();
    const answers: ((response: Response) => void)[] = [];
    reply = () => new Promise(resolve => { answers.push(resolve); });
    fireEvent.click(button);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(answers).toHaveLength(1);

    const told = screen.getByText('잠시 후 다시 시도해 주세요.');
    await act(async () => { answers[0]?.(failure()); });
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(button).toHaveFocus();
    expect(told).not.toBeInTheDocument();
    expect(screen.getByText('응답 양식을 불러오지 못했습니다.')).toBeInTheDocument();

    reply = () => new Response(JSON.stringify(FORM), { status: 200, headers: { 'content-type': 'application/json' } });
    fireEvent.click(button);
    expect(await screen.findByTestId('survey-respondent-form')).toBeInTheDocument();
    expect(button).not.toBeInTheDocument();
  });

  it.each([
    [403, 'permission.denied', '응답 양식을 불러오지 못했습니다.'],
    [404, 'not_found.record', SURVEY_PARTICIPATION_COPY.notFoundTitle],
    [409, 'conflict.survey_not_open', SURVEY_PARTICIPATION_COPY.backToParticipation],
  ])('a %d answer, first or after a retry, keeps its own message', async (status, code, message) => {
    open(refusal(status, code));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('잠시 후 다시 시도해 주세요.')).toBeNull();
    cleanup();
    client.clear();
    open(failure);
    const button = await screen.findByRole('button', { name: '다시 시도' });
    reply = refusal(status, code);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText('잠시 후 다시 시도해 주세요.')).toBeNull());
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});
