import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { TaskRequestDecisionSection } from '../TaskRequestDecisionSection';

// #5131: «반려» is an outline action whose hover paints a 10% danger tint under its label. The label takes the shared danger
// label colour; `status-severity-contrast.test.ts` of @ap/ui holds that pair at 4.5:1 or more on the tint.
it('labels «반려» with the shared danger text colour, not the vivid accent', () => {
  render(
    <TaskRequestDecisionSection
      names={{ actorsById: {}, managedSystemsById: {} }}
      resultingTask={null}
      decision={
        {
          canApprove: true,
          canReject: true,
          canRequestEvidence: false,
          isPending: false,
          approve: vi.fn(),
          reject: vi.fn(),
          requestEvidence: vi.fn(),
        } as never
      }
      conversion={{ open: false, setOpen: vi.fn(), canConvert: false } as never}
      link={{ open: false, setOpen: vi.fn(), canLinkExisting: false, link: vi.fn() } as never}
      teamCandidates={[]}
    />,
  );

  const reject = screen.getByRole('button', { name: '반려' });
  expect(reject).toHaveClass('text-text-danger-label');
  expect(reject).not.toHaveClass('text-accent-danger');
});
