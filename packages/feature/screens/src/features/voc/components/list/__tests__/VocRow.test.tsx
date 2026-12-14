import { type VocListItem, vocListItemSchema } from '@ap/feature-shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { VocRow } from '../VocRow';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BASE_VOC: VocListItem = {
  id: '00000000-0000-0000-0000-000000000001',
  display_id: 'VOC-001',
  title: 'Test VOC title',
  primary_managed_system_id: 'ms-aaa',
  analytics_area_id: null,
  reporter_id: 'user-1',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
  updated_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

const MANAGED_SYSTEM = {
  name: 'Tableau',
  mark: '#5e6ad2',
  archived: false,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('<VocRow>', () => {
  it.each([false, true])('uses secondary metadata on hover and selection (selected=%s)', selected => {
    render(<VocRow voc={{ ...BASE_VOC, attachment_count: 2 }} selected={selected} onSelect={vi.fn()} managedSystem={null} areaName="Area" />);
    expect(screen.getByRole('row')).toHaveClass('group/voc-row');
    // Hover must not cover the selected surface (#2485).
    expect(screen.getByRole('row')).toHaveClass(selected ? 'bg-surface-row-selected' : 'hover:bg-surface-row-hover');
    expect(screen.getByRole('row').classList.contains('hover:bg-surface-row-hover')).toBe(!selected);
    expect(screen.getByRole('row')).toHaveAttribute('data-list-row');
    expect(screen.getByRole('row').hasAttribute('data-selected')).toBe(selected);
    for (const meta of [screen.getByText('Area').parentElement, screen.getByLabelText('첨부 2개')]) expect(meta).toHaveClass('row-meta');
  });
  it.each([false, true])('keeps the VOC number unbroken (permissionLimited=%s)', (permissionLimited) => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={vi.fn()} managedSystem={null} permissionLimited={permissionLimited} />);
    expect(screen.getByText('VOC-001')).toHaveClass('whitespace-nowrap', 'shrink-0');
  });

  it.each([false, true])('bounds a long ID while adjacent content wraps (permissionLimited=%s)', (permissionLimited) => {
    const displayId = 'VOC-1234567890123456789';
    render(<VocRow voc={{ ...BASE_VOC, display_id: displayId, attachment_count: 2 }} selected={false} onSelect={vi.fn()} managedSystem={null} permissionLimited={permissionLimited} />);
    const id = screen.getByText(displayId);
    expect(id).toHaveClass('max-w-full', 'truncate', 'whitespace-nowrap', 'shrink-0');
    expect(id).toHaveAttribute('title', displayId);
    expect(id.parentElement).toHaveClass('min-w-0', 'flex-wrap');
    expect(id.parentElement?.parentElement).toHaveClass('flex-1', 'min-w-0');
  });

  let onSelect: Mock<() => void>;

  beforeEach(() => {
    onSelect = vi.fn();
  });

  it('renders title in default variant', () => {
    render(
      <VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={MANAGED_SYSTEM} />,
    );
    expect(screen.getByText('Test VOC title')).toBeInTheDocument();
  });

  it('renders display_id', () => {
    render(
      <VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={MANAGED_SYSTEM} />,
    );
    expect(screen.getByText('VOC-001')).toBeInTheDocument();
  });

  it('renders ManagedSystemPill name when managedSystem provided', () => {
    render(
      <VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={MANAGED_SYSTEM} />,
    );
    expect(screen.getByText('Tableau')).toBeInTheDocument();
  });

  it('renders the shared unassigned badge when both owner ids are null', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    expect(screen.getByText('담당자 없음')).toBeInTheDocument();
  });

  it('does NOT render the unassigned badge when an owner is resolved', () => {
    const vocWithOwner: VocListItem = { ...BASE_VOC, owner_user_id: 'user-2' };
    render(
      <VocRow
        voc={vocWithOwner}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
        owner={{ display_name: '박서연' }}
      />,
    );
    expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
  });

  it.each([
    { ownerTeamName: '운영팀', label: '팀 · 운영팀' },
    { ownerTeamName: null, label: '팀 · 팀 00000000' },
  ])('keeps the team owner label in Inbox when the resolved team name is $ownerTeamName', ({ ownerTeamName, label }) => {
    render(
      <VocRow
        voc={{ ...BASE_VOC, owner_team_id: '00000000-0000-4000-8000-000000000050' }}
        selected={false}
        onSelect={onSelect}
        showIdentityColumns
        ownerTeamName={ownerTeamName}
      />,
    );

    const owner = screen.getByTitle(label);
    expect(owner).toHaveTextContent(label);
    expect(owner.previousElementSibling).toHaveTextContent('담당자');
    expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
  });

  it.each([{ reporterView: true }, { permissionLimited: true }])(
    'hides identity names and roles for %o even when columns are requested',
    (visibility) => {
      render(
        <VocRow
          voc={{ ...BASE_VOC, owner_user_id: 'user-2' }}
          selected={false}
          onSelect={onSelect}
          showIdentityColumns
          owner={{ display_name: '박서연' }}
          reporter={{ display_name: '김민수' }}
          {...visibility}
        />,
      );

      expect(screen.queryByRole('term')).not.toBeInTheDocument();
      expect(screen.queryByText('박서연')).not.toBeInTheDocument();
      expect(screen.queryByText('김민수')).not.toBeInTheDocument();
    },
  );

  it('reserves the owner column for a row whose owner fields were withheld', () => {
    const { owner_user_id: _owner, owner_team_id: _team, ...voc } = BASE_VOC;
    render(
      <VocRow voc={voc} selected={false} onSelect={onSelect} showIdentityColumns reporter={{ display_name: '김민수' }} />,
    );

    expect(screen.queryByText('담당자')).not.toBeInTheDocument();
    expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
    expect(screen.getByText('김민수')).toBeVisible();
  });

  it('renders the SeverityBadge label on the meta line', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    // SeverityBadge for 'high' renders the Korean label 높음.
    expect(screen.getByText('높음')).toBeInTheDocument();
  });

  it('does NOT render a SeverityBadge when severity is null', () => {
    const vocNoSeverity: VocListItem = { ...BASE_VOC, severity: null };
    render(
      <VocRow voc={vocNoSeverity} selected={false} onSelect={onSelect} managedSystem={null} />,
    );
    expect(screen.queryByText('높음')).not.toBeInTheDocument();
  });

  it('does not render a same-Managed-System peer count in list rows', () => {
    render(
      <VocRow
        voc={{ ...BASE_VOC, similar_count: 4 }}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
      />,
    );

    expect(screen.queryByText(/similar|같은 시스템의 VOC/i)).not.toBeInTheDocument();
  });

  it('renders the attachment count chip when attachment_count > 0', () => {
    render(
      <VocRow
        voc={{ ...BASE_VOC, attachment_count: 3 }}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
      />,
    );
    expect(screen.getByLabelText('첨부 3개')).toHaveTextContent('3');
  });

  it('does NOT render the attachment count chip when attachment_count is 0', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    expect(screen.queryByLabelText('첨부 0개')).not.toBeInTheDocument();
  });

  it('keeps the attachment count chip without a same-Managed-System peer chip', () => {
    render(
      <VocRow
        voc={{ ...BASE_VOC, attachment_count: 2, similar_count: 5 }}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
      />,
    );
    expect(screen.getByLabelText('첨부 2개')).toHaveTextContent('2');
    expect(screen.queryByText(/similar|같은 시스템의 VOC/i)).not.toBeInTheDocument();
  });

  it('renders amber "분석 영역 없음" when analytics_area_id is null', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    expect(screen.getByText('분석 영역 없음')).toBeInTheDocument();
  });

  it('renders the resolved area name instead of "분석 영역 없음" when present', () => {
    const vocWithArea: VocListItem = { ...BASE_VOC, analytics_area_id: 'area-1' };
    render(
      <VocRow
        voc={vocWithArea}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
        areaName="Finance"
      />,
    );
    expect(screen.getByText('Finance')).toBeInTheDocument();
    expect(screen.queryByText('분석 영역 없음')).not.toBeInTheDocument();
  });

  it('calls onSelect on click', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    fireEvent.click(screen.getByRole('row'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('calls onSelect on Enter key', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    fireEvent.keyDown(screen.getByRole('row'), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('calls onSelect on Space key', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    fireEvent.keyDown(screen.getByRole('row'), { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('sets aria-selected=false when not selected', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    expect(screen.getByRole('row')).toHaveAttribute('aria-selected', 'false');
  });

  it('sets aria-selected=true when selected', () => {
    render(<VocRow voc={BASE_VOC} selected={true} onSelect={onSelect} managedSystem={null} />);
    expect(screen.getByRole('row')).toHaveAttribute('aria-selected', 'true');
  });

  it('applies the selected-row token + left accent bar when selected', () => {
    render(<VocRow voc={BASE_VOC} selected={true} onSelect={onSelect} managedSystem={null} />);
    const row = screen.getByRole('row');
    // Prototype parity: tinted selected background
    expect(row.className).toContain('bg-surface-row-selected');
    // The shared selection marker is 2px; severity pills remain 3px.
    const bar = row.querySelector('[data-testid="voc-row-left-bar"]');
    expect(bar).not.toBeNull();
    expect(bar).toHaveClass('absolute', 'inset-y-0', 'left-0', 'w-0.5', 'bg-border-selected');
    expect(bar).not.toHaveClass('w-row-accent', 'rounded-r-sm');
  });

  it.each([['high'], ['low'], ['medium'], ['critical'], [null]] as const)(
    'draws no left bar on an unselected row (severity %s) and keeps the severity badge',
    (severity) => {
      const voc: VocListItem = { ...BASE_VOC, severity };
      const { container } = render(
        <VocRow voc={voc} selected={false} onSelect={onSelect} managedSystem={null} />,
      );
      expect(screen.queryByTestId('voc-row-left-bar')).toBeNull();
      if (severity === null) expect(container.querySelector('[data-severity]')).toBeNull();
      else expect(container.querySelector('[data-severity]')).not.toBeNull();
    },
  );

  it('draws no left bar on an unselected permission-limited row', () => {
    render(
      <VocRow
        voc={BASE_VOC}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
        permissionLimited={true}
      />,
    );
    expect(screen.queryByTestId('voc-row-left-bar')).toBeNull();
  });

  it('renders permission-limited variant — title replaced by peek', () => {
    render(
      <VocRow
        voc={BASE_VOC}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
        permissionLimited={true}
      />,
    );
    // Title should be absent
    expect(screen.queryByText('Test VOC title')).not.toBeInTheDocument();
    // display_id should be present
    expect(screen.getByText('VOC-001')).toBeInTheDocument();
  });

  it('applies opacity-60 in permission-limited variant', () => {
    render(
      <VocRow
        voc={BASE_VOC}
        selected={false}
        onSelect={onSelect}
        managedSystem={null}
        permissionLimited={true}
      />,
    );
    expect(screen.getByRole('row').className).toContain('opacity-60');
  });

  it('omits the standalone severity glyph when severity is null and has no stripe', () => {
    const vocNoSeverity: VocListItem = { ...BASE_VOC, severity: null };
    const { container } = render(
      <VocRow voc={vocNoSeverity} selected={false} onSelect={onSelect} managedSystem={null} />,
    );
    expect(container.querySelector('[data-severity]')).toBeNull();
    expect(screen.queryByLabelText('심각도 미지정')).not.toBeInTheDocument();
    expect(screen.queryByTestId('voc-row-left-bar')).toBeNull();
  });

  it('renders relative time in trailing area', () => {
    render(<VocRow voc={BASE_VOC} selected={false} onSelect={onSelect} managedSystem={null} />);
    // Should contain some Korean time text
    const rowEl = screen.getByRole('row');
    expect(rowEl.textContent).toMatch(/분|시간|일/);
  });
});

it('hides absent severity after parsing the reporter wire row', () => {
  const { severity: _hidden, ...wire } = BASE_VOC;
  const voc = vocListItemSchema.parse({
    ...wire,
    primary_managed_system_id: BASE_VOC.id,
    reporter_id: BASE_VOC.id,
  });
  const { container } = render(<VocRow voc={voc} selected={false} onSelect={vi.fn()} />);
  expect(container.querySelector('[data-severity]')).toBeNull();
  expect(screen.queryByText('높음')).not.toBeInTheDocument();
  expect(screen.queryByTestId('voc-row-left-bar')).toBeNull();
});

it('announces a triaged medium row once in Korean', () => {
  const voc = vocListItemSchema.parse({
    ...BASE_VOC,
    primary_managed_system_id: BASE_VOC.id,
    reporter_id: BASE_VOC.id,
    severity: 'medium',
    triage_state: 'triaged',
  });
  const { container } = render(<VocRow voc={voc} selected={false} onSelect={vi.fn()} />);
  expect(screen.getAllByRole('img', { name: '심각도 중간' })).toHaveLength(1);
  const indicators = container.querySelectorAll('[data-severity]');
  expect(
    Array.from(indicators).filter((el) => el.getAttribute('aria-hidden') !== 'true'),
  ).toHaveLength(0);
});
