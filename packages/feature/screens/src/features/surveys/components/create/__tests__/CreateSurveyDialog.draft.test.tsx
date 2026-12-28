import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchCapabilityScope } from '../../../../../lib/api';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { linkedTask } from '../../../../../test/fixtures/finding-detail';
import {
  surveyTemplateVisualFixture,
  surveyVisualFixture,
} from '../../../../../test/fixtures/surveys';
import { CreateSurveyDialog } from '../../../../../test/surveys-host/screen';

const fetchCapabilityScopeMock = vi.hoisted(() =>
  vi.fn(async () => ({ scope: { kind: 'all' as const } })),
);

vi.mock('../../../../../lib/api', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api')>()),
  fetchManagedSystems: async () => ({
    items: [
      {
        id: surveyVisualFixture.primary_managed_system_id,
        name: 'Revenue Analytics',
        archived_at: null,
      },
      { id: '99999999-9999-4999-8999-999999999999', name: 'Another System', archived_at: null },
    ],
  }),
  fetchCapabilityScope: fetchCapabilityScopeMock,
  fetchAnalyticsAreas: async () => ({ items: [] }),
}));
vi.mock('../../../../../lib/api/permission-reads', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api/permission-reads')>()),
  fetchCapabilityScopeViaClient: fetchCapabilityScopeMock,
}));
vi.mock('../../../../../lib/api/registry-reads', async (original) => ({
  ...(await original<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({
    items: [
      {
        id: surveyVisualFixture.primary_managed_system_id,
        name: 'Revenue Analytics',
        archived_at: null,
      },
      { id: '99999999-9999-4999-8999-999999999999', name: 'Another System', archived_at: null },
    ],
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(fetchCapabilityScope).mockImplementation(async () => ({ scope: { kind: 'all' } }));
});

async function choose(user: ReturnType<typeof userEvent.setup>, name: string, option: string) {
  screen.getByRole('combobox', { name }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('CreateSurveyDialog draft preservation', () => {
  it('keeps the chosen outcome Task over a successful re-read of the template', async () => {
    const user = userEvent.setup();
    let reads = 0;
    const task = {
      ...linkedTask,
      primary_managed_system_id: surveyVisualFixture.primary_managed_system_id,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/templates?')) {
          reads += 1;
          await new Promise((r) => setTimeout(r, 40));
          return new Response(JSON.stringify(surveyTemplateVisualFixture));
        }
        if (String(url).includes('/tasks')) {
          return new Response(JSON.stringify({ items: [task], page: { has_more: false } }));
        }
        return new Response(JSON.stringify({ items: [] }));
      }),
    );

    const client = createFeatureQueryClient();
    const point = ['permission-check', 'unrelated', 'x'];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });

    render(
      <QueryClientProvider client={client}>
        <CreateSurveyDialog open onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    await choose(user, '시작 방법', '기본 템플릿');
    await choose(user, '시스템', 'Revenue Analytics');
    const outcome = surveyTemplateVisualFixture.items.find((item) => item.type === 'outcome');
    await user.click(
      await screen.findByRole('radio', { name: new RegExp(outcome?.title.slice(0, 7) ?? '') }),
    );
    const picker = () => screen.getByRole('combobox', { name: '효과를 확인할 Task (선택)' });
    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: new RegExp(task.display_id) }));
    await waitFor(() => expect(picker()).toHaveTextContent(task.display_id));

    const before = reads;
    act(() => {
      client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    });
    await waitFor(() => expect(reads).toBe(before + 1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(picker()).toHaveTextContent(task.display_id);
  });
});
