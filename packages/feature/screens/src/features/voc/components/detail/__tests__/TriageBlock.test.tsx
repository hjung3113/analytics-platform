import { personStates, testPersonId } from '../../../../../test/person-states';
import { TRIAGE_STATE_LABELS } from '../../../../../lib/copy/enum-labels';
import { triageStateEnumSchema } from '@ap/feature-shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TriageBlock } from '../TriageBlock';
import { DETAIL_ENVELOPE } from './_fixtures';

describe('<TriageBlock>', () => {
  it('renders section title', () => {
    render(<TriageBlock voc={DETAIL_ENVELOPE} canTriage={false} onOpenTriage={vi.fn()} />);
    expect(screen.getByText('분류 (읽기 전용)')).toBeInTheDocument();
  });

  it('shows SeverityBadge when severity is non-null', () => {
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, severity: 'critical' }}
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    // SeverityBadge renders Korean label '심각' for 'critical'
    expect(screen.getByText('심각')).toBeInTheDocument();
  });

  it('shows "미설정" when severity is null', () => {
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, severity: null }}
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText('미설정')).toBeInTheDocument();
  });

  it('shows the shared unassigned badge when owner_user_id and owner_team_id are both null', () => {
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, owner_user_id: null, owner_team_id: null }}
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText('담당자 없음')).toBeInTheDocument();
  });

  it('shows resolved owner display name when owner_user_id is present', () => {
    const ownerId = '00000000-0000-0000-0000-000000000099';
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, owner_user_id: ownerId, owner_team_id: null }}
        ownerDisplayName="정담당"
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText('정담당')).toBeInTheDocument();
    expect(screen.queryByText(`Actor ${ownerId.slice(0, 8)}`)).not.toBeInTheDocument();
  });

  it('shows "미지정" in amber text when analytics_area_id is null', () => {
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, analytics_area_id: null }}
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText('미지정')).toBeInTheDocument();
  });

  it('shows analytics area name when present', () => {
    const areaId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, analytics_area_id: areaId }}
        analyticsAreaName="결제 경험"
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText('결제 경험')).toBeInTheDocument();
    expect(screen.queryByText(areaId.slice(0, 8))).not.toBeInTheDocument();
  });

  it.each(triageStateEnumSchema.options)('renders a display label for triage state %s', (state) => {
    render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, triage_state: state }}
        canTriage={false}
        onOpenTriage={vi.fn()}
      />,
    );
    expect(screen.getByText(TRIAGE_STATE_LABELS[state])).toBeInTheDocument();
    expect(screen.queryByText(state, { exact: true })).not.toBeInTheDocument();
  });

  it('opens the triage console once when authorized', () => {
    const onOpenTriage = vi.fn();
    render(<TriageBlock voc={DETAIL_ENVELOPE} canTriage onOpenTriage={onOpenTriage} />);

    fireEvent.click(screen.getByTestId('triage-open-console'));
    expect(onOpenTriage).toHaveBeenCalledTimes(1);
  });

  it('omits the triage-console button when unauthorized', () => {
    render(<TriageBlock voc={DETAIL_ENVELOPE} canTriage={false} onOpenTriage={vi.fn()} />);

    expect(screen.getByText('분류 (읽기 전용)')).toBeInTheDocument();
    expect(screen.queryByTestId('triage-open-console')).toBeNull();
  });

  it('renders all four read-only triage fields regardless of capability', () => {
    render(<TriageBlock voc={DETAIL_ENVELOPE} canTriage={false} onOpenTriage={vi.fn()} />);

    for (const label of ['심각도', '담당자', '분석 영역', '분류 상태']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});

it('aligns a leading property heading and its action in one centered row without the standalone top gap', () => {
  render(<TriageBlock voc={DETAIL_ENVELOPE} canTriage onOpenTriage={() => {}} leading />);
  const title = screen.getByRole('heading', { name: '분류 (읽기 전용)' });
  const action = screen.getByRole('button', { name: '분류에서 변경' });
  expect(title.parentElement).toBe(action.parentElement);
  expect(title.parentElement).toHaveClass('flex', 'items-center', 'mb-4');
  expect(title).toHaveClass('mb-0');
  expect(title.parentElement?.parentElement).not.toHaveClass('mt-8');
});


it('renders a team owner instead of the unassigned badge', () => {
  render(
    <TriageBlock
      voc={{ ...DETAIL_ENVELOPE, owner_user_id: null, owner_team_id: '00000000-0000-4000-8000-000000000050' }}
      ownerTeamName="운영팀"
      canTriage={false}
    />,
  );
  expect(screen.getByText('팀 · 운영팀')).toBeInTheDocument();
  expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
});

it.each(['name', 'login', 'blank', 'uuid', 'lookingUp', 'failed'] as const)(
  'renders the read-only VOC triage owner in the %s state',
  state => {
    const { displayName, email, pending, label } = personStates[state];
    const { container } = render(
      <TriageBlock
        voc={{ ...DETAIL_ENVELOPE, owner_user_id: testPersonId, owner_team_id: null }}
        ownerDisplayName={displayName}
        ownerEmail={email}
        ownerPending={pending}
        canTriage={false}
      />,
    );
    expect(screen.getByText(label)).toBeInTheDocument();
    if (state !== 'name' && state !== 'login') {
      expect(container.querySelector('.border-dashed')).toHaveTextContent('');
    }
  },
);

it('writes severity as mark and word, and fills only the missing owner (#4765)', () => {
  render(<TriageBlock voc={{ ...DETAIL_ENVELOPE, severity: 'critical', owner_user_id: null, owner_team_id: null }} canTriage={false} />);
  expect(screen.getByRole('img', { name: '심각도 심각' }).className).not.toMatch(/(^| )bg-/);
  expect(screen.getByText('담당자 없음')).toHaveClass('bg-accent-danger/10');
});
