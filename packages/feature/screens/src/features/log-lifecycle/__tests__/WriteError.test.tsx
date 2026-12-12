import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { WriteError } from '../presentation';

afterEach(cleanup);

describe('WriteError for an open Round', () => {
  it.each([
    { field: 'toStage', text: 'Stage: The open Round’s Gate controls this move.' },
    { field: 'projectId', text: 'Input: An open Round already exists.' },
    {
      field: 'toStage',
      labels: {
        fields: { toStage: { en: 'Next stage', ko: '다음 단계' } },
        reasons: { open_round_exists: { en: 'See the current Round.', ko: '현재 차수를 확인해 주세요.' } },
      },
      text: 'Next stage: See the current Round.',
    },
  ])('shows $text', ({ field, labels, text }) => {
    render(<MenuQueryHost lang="en">
      <WriteError labels={labels} result={{
        outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: [field], code: 'open_round_exists' }],
      }} />
    </MenuQueryHost>);
    expect(within(screen.getByRole('alert')).getByText(text)).toBeVisible();
  });
});
