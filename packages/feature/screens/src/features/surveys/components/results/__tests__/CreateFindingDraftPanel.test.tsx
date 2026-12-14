import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

const mutation = vi.hoisted(() => ({
  error: new Error('raw server error'),
  isPending: false,
  mutate: vi.fn(),
}));

vi.mock('../../../hooks/useCreateFindingFromSurveyResponse', () => ({
  useCreateFindingFromSurveyResponse: () => mutation,
}));

import { CreateFindingDraftPanel, type FindingDraftInput } from '../CreateFindingDraftPanel';

function FindingDraftFixture() {
  const [draft, setDraft] = useState<FindingDraftInput>({ excerptIds: [], severity: 'medium' });
  return (
    <CreateFindingDraftPanel
      draft={draft}
      groups={[[{ id: 'excerpt-1', response_id: 'response-1', text: '응답 발췌' }]]}
      onDraftChange={setDraft}
      scopedResponseId="response-1"
      surveyId="survey-1"
    />
  );
}

describe('CreateFindingDraftPanel', () => {
  it('shows mapped Korean copy when creating a Finding fails', () => {
    render(<FindingDraftFixture />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
    );
    expect(screen.queryByText('raw server error')).not.toBeInTheDocument();
  });
});
