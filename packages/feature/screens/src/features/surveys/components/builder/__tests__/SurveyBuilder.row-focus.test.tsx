import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Survey, SurveyQuestion } from '../../../types';
import { SurveyBuilder } from '../SurveyBuilder';

const survey: Survey = {
  id: '00000000-0000-4000-8000-000000000001',
  display_id: 'SRV-1',
  title: '편집 중인 설문',
  type: 'discovery',
  status: 'draft',
  description: null,
  primary_managed_system_id: '11111111-1111-4111-8111-111111111111',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: '22222222-2222-4222-8222-222222222222',
  opened_at: null,
  closed_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-20T00:00:00.000Z',
  questions: [],
  outcome_task_link: null,
};

const question = (number: number, optionCount = 4): SurveyQuestion => ({
  id: `10000000-0000-4000-8000-00000000000${number}`,
  survey_id: survey.id,
  kind: 'single_choice',
  prompt: `질문 ${number}`,
  is_required: false,
  options: Array.from({ length: optionCount }, (_, index) => ({ key: `option-${index}`, label: `답 ${index + 1}` })),
  rating_min: null,
  rating_max: null,
  rating_low_label: null,
  rating_high_label: null,
  sort_order: number - 1,
  branch_depth: 0,
  branch_parent_question_id: null,
  branch_trigger_option_key: null,
});

function mount(questions: SurveyQuestion[]) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <SurveyBuilder sharedRead={{ state: 'known', value: { ...survey, questions } }} canManage onBack={() => {}} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

function focusPlace() {
  const focused = document.activeElement;
  if (focused === document.body) return 'body';
  return focused?.getAttribute('aria-label') ?? focused?.getAttribute('data-testid') ?? focused?.textContent?.trim().slice(0, 20);
}

const questionDelete = (number: number) => screen.getByRole('button', { name: `Q${number} 질문 삭제` });
const optionDelete = (number: number) => screen.getByRole('button', { name: `옵션 ${number} 삭제` });

describe('survey builder row focus', () => {
  it.each([
    { place: 'middle', count: 3, removed: 2, target: 'Q2 질문 삭제', remaining: 3 },
    { place: 'last', count: 3, removed: 3, target: 'Q2 질문 삭제', remaining: 2 },
    { place: 'only', count: 1, removed: 1, target: 'survey-question-kind-single_choice', remaining: null },
  ])('moves focus after pressing Enter on the $place question delete button', async ({ count, removed, target, remaining }) => {
    const user = mount(Array.from({ length: count }, (_, index) => question(index + 1)));
    const button = questionDelete(removed);
    button.focus();
    await user.keyboard('{Enter}');

    expect(button.isConnected).toBe(false);
    expect(focusPlace()).toBe(target);
    if (remaining !== null) {
      expect(document.activeElement?.closest('[data-testid]')?.getAttribute('data-testid')).toBe(`survey-question-row-${question(remaining).id}`);
    }
  });

  it.each([
    { place: 'middle', count: 4, removed: 2, target: '옵션 2 삭제' },
    { place: 'last', count: 4, removed: 4, target: '옵션 3 삭제' },
    { place: 'minimum', count: 3, removed: 2, target: '옵션 추가' },
  ])('moves focus after pressing Space on an option delete button at $place', async ({ count, removed, target }) => {
    const user = mount([question(1, count)]);
    const button = optionDelete(removed);
    button.focus();
    await user.keyboard(' ');

    expect(button.isConnected).toBe(false);
    expect(focusPlace()).toBe(target);
    if (count === 3) {
      expect(optionDelete(1)).toBeDisabled();
      expect(optionDelete(2)).toBeDisabled();
    }
  });

  it.each([
    ['question', questionDelete],
    ['option', optionDelete],
  ] as const)('keeps %s deletion disabled during a write', async (_, getDeleteButton) => {
    let answer!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { answer = resolve; });
    const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(response);
    try {
      const user = mount([question(1), question(2)]);
      const title = screen.getByRole('textbox', { name: '설문 제목' });
      await user.type(title, ' 수정');
      await user.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(fetch).toHaveBeenCalled());
      title.focus();
      const button = getDeleteButton(1);
      expect(button).toBeDisabled();
      button.focus();
      expect(focusPlace()).toBe('설문 제목');
      await user.keyboard('{Enter}');
      expect(button.isConnected).toBe(true);
    } finally {
      await act(async () => {
        answer(new Response(null, { status: 500 }));
      });
      fetch.mockRestore();
    }
  });

  it('keeps the focus moved to the editor before the removal renders', async () => {
    mount([question(1), question(2), question(3)]);
    const title = screen.getByRole('textbox', { name: '설문 제목' });
    const button = questionDelete(2);
    await act(async () => {
      button.focus();
      button.click();
      title.focus();
    });
    expect(button.isConnected).toBe(false);
    expect(focusPlace()).toBe('설문 제목');
  });

  it('moves focus after confirming the removal of a question with a branch', async () => {
    const parent = question(1);
    const user = mount([parent, {
      ...question(2),
      branch_depth: 1,
      branch_parent_question_id: parent.id,
      branch_trigger_option_key: 'option-0',
    }]);
    const button = questionDelete(1);
    button.focus();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('alertdialog');
    within(dialog).getByRole('button', { name: '삭제' }).focus();
    await user.keyboard('{Enter}');
    expect(button.isConnected).toBe(false);
    expect(focusPlace()).toBe('Q1 질문 삭제');
  });
});
