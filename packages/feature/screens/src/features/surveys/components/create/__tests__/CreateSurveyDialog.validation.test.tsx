import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { CreateSurveyDialog } from '../CreateSurveyDialog';

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  reset: vi.fn(),
  queries: {} as Record<string, { data?: unknown; isLoading?: boolean; isPending?: boolean; isError?: boolean; refetch?: ReturnType<typeof vi.fn> }>,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ getQueryCache: () => ({ findAll: () => [] }) }),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => mocks.queries[String(queryKey[0])] ?? { data: undefined },
}));

vi.mock('../../../hooks/useSurveys', () => ({
  useCreateSurvey: () => ({
    mutateAsync: mocks.mutateAsync,
    reset: mocks.reset,
    isPending: false,
    isError: false,
  }),
  useSurveyCopySource: () => ({ data: undefined, error: null, isFetching: false, isError: false }),
  useSurveyCopySources: () => ({
    data: { pages: [] },
    isFetching: false,
    isFetchingNextPage: false,
    isError: false,
    isSuccess: true,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useSurveyTemplates: () => ({ data: { items: [] }, isFetching: false, isError: false, refetch: vi.fn() }),
}));

beforeEach(() => {
  mocks.mutateAsync.mockReset();
  mocks.reset.mockReset();
  mocks.queries = {};
});

it('keeps submit enabled for invalid input, shows the title error, and focuses the first invalid field', async () => {
  const user = userEvent.setup();
  render(<CreateSurveyDialog open onClose={() => {}} onCreated={() => {}} />);

  const submit = screen.getByTestId('survey-create-submit');
  const title = screen.getByRole('textbox', { name: '제목' });
  expect(submit).toBeEnabled();
  expect(title).not.toHaveAttribute('aria-invalid');

  await user.click(submit);

  expect(screen.getByText('설문 제목을 입력해 주세요.')).toBeVisible();
  expect(title).toHaveAttribute('aria-invalid', 'true');
  expect(title).toHaveFocus();
  expect(mocks.mutateAsync).not.toHaveBeenCalled();
});

it.each(['managed-systems', 'permission-scope'] as const)('shows loading and error/retry states for %s', async (queryKey) => {
  const refetch = vi.fn();
  mocks.queries = { 'managed-systems': { data: { items: [] } }, 'permission-scope': { data: { scope: { kind: 'all' } } }, [queryKey]: { data: undefined, isLoading: true, isPending: true, refetch } };
  const { unmount } = render(<CreateSurveyDialog open onClose={() => {}} onCreated={() => {}} />);
  expect(screen.getByLabelText('시스템 목록을 불러오는 중입니다.')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
  expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
  unmount();
  mocks.queries[queryKey] = { data: undefined, isError: true, refetch };
  render(<CreateSurveyDialog open onClose={() => {}} onCreated={() => {}} />);
  expect(screen.getByRole('alert')).toHaveTextContent('시스템 목록을 불러오지 못했습니다.');
  expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
  expect(screen.getByTestId('survey-create-submit')).toBeDisabled();
  await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});
