import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mutation = vi.hoisted(() => ({
  mutate: vi.fn(({ onFailure }: { onFailure: (error: Error) => void }) => {
    onFailure(new Error('raw server error'));
  }),
}));

vi.mock('../../../hooks/useCreateFindingFromSurveyResponse', () => ({
  useCreateFindingFromSurveyResponse: () => mutation,
}));

import { CreateFindingDraftPanel } from '../CreateFindingDraftPanel';

function FindingDraftFixture() {
  const [error, setError] = useState<string | null>(null);
  return (
    <CreateFindingDraftPanel
      errorMessage={error}
      groups={[[{ id: 'excerpt-1', response_id: 'response-1', text: '응답 발췌' }]]}
      onClose={vi.fn()}
      onError={setError}
      scopedResponseId="response-1"
      surveyId="survey-1"
    />
  );
}

describe('CreateFindingDraftPanel', () => {
  it('keeps submit disabled until an excerpt is selected', () => {
    render(<FindingDraftFixture />);

    expect(screen.getByTestId('survey-create-finding-submit')).toBeDisabled();
  });

  it('calls onClose with the cancel reason when Cancel is clicked', () => {
    const onClose = vi.fn();
    render(
      <CreateFindingDraftPanel
        errorMessage={null}
        groups={[]}
        onClose={onClose}
        onError={vi.fn()}
        surveyId="survey-1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    expect(onClose).toHaveBeenCalledExactlyOnceWith('cancel');
  });

  it('shows mapped Korean copy when creating a Finding fails', () => {
    render(<FindingDraftFixture />);
    fireEvent.click(screen.getByTestId('survey-finding-excerpt-excerpt-1'));
    fireEvent.click(screen.getByTestId('survey-create-finding-submit'));

    expect(screen.getByRole('alert')).toHaveTextContent(
      '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
    );
    expect(screen.queryByText('raw server error')).not.toBeInTheDocument();
  });
});
