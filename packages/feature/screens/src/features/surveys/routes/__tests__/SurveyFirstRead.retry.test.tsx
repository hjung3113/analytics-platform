// The first read of a survey screen failed: «다시 시도» stays in place with the focus while it reads again (#4801), as on the triage screen (#4782).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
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
const PATHS = { survey: `/surveys/${S1.id}`, permission: '/me/permissions/check', session: '/me' };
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
