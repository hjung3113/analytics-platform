import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/api';

import { SurveyStatusConfirmationDialog } from '../SurveyStatusConfirmationDialog';

function renderDialog(error: ApiError | null): void {
  render(
    <SurveyStatusConfirmationDialog
      open
      target="open"
      isPending={false}
      error={error}
      onClose={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
}

describe('SurveyStatusConfirmationDialog error copy (#561)', () => {
  it('renders a named cancel action', () => {
    renderDialog(null);

    expect(screen.getByRole('button', { name: '취소' })).toBeInTheDocument();
  });

  it.each([
    ['a network TypeError', new TypeError('Failed to fetch')],
    ['a non-JSON body SyntaxError', new SyntaxError('Unexpected token <')],
  ])('shows the generic failure copy for %s instead of crashing', (_label, error) => {
    // The mutation error type claims ApiError, but apiClient passes these through.
    renderDialog(error as unknown as ApiError);

    expect(screen.getByRole('alert')).toHaveTextContent(
      '상태 변경에 실패했습니다. 다시 시도하세요.',
    );
  });

  it('still maps a validation envelope to the specific copy', () => {
    renderDialog(
      new ApiError(422, {
        code: 'validation.failed',
        message: 'invalid',
        detail: { fields: [{ path: ['questions'], code: 'required' }] },
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      '설문 시작 전에 질문을 하나 이상 추가해야 합니다.',
    );
  });

  it('maps status invalid_transition via the shared helper and ignores non-validation envelopes', () => {
    const { rerender } = render(
      <SurveyStatusConfirmationDialog
        open
        target="open"
        isPending={false}
        error={
          new ApiError(422, {
            code: 'validation.failed',
            message: 'invalid transition',
            detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
          })
        }
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      '이 설문은 더 이상 시작할 수 없는 상태입니다.',
    );

    rerender(
      <SurveyStatusConfirmationDialog
        open
        target="close"
        isPending={false}
        error={
          new ApiError(409, {
            code: 'conflict.stale_write',
            message: 'not validation.failed',
            detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
          })
        }
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      '상태 변경에 실패했습니다. 다시 시도하세요.',
    );
  });

  it('discloses before launch that all workspace members receive the survey (#4037 7-03)', () => {
    renderDialog(null);

    expect(
      screen.getByText(
        '설문을 시작하면 워크스페이스의 모든 구성원에게 공개되어 응답 수집이 시작됩니다.',
      ),
    ).toBeInTheDocument();
  });
});
