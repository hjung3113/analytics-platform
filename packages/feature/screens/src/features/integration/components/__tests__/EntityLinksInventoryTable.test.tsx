import type { EntityLinkDto } from '@ap/feature-shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ListFrame } from '../../../../components/ListFrame';
import { EntityLinksInventoryTable } from '../EntityLinksInventoryTable';

const ALLOWED_LINK = {
  id: '10000000-0000-0000-0000-000000000001',
  source_type: 'finding',
  source_id: '20000000-0000-0000-0000-000000000002',
  source_summary: {
    type: 'finding',
    id: '20000000-0000-0000-0000-000000000002',
    display_id: 'FIN-12',
    title: '매출 리포트 지연',
    summary: '응답 시간이 늘어남',
    severity: 'high',
    confidence: null,
    status: 'active',
    primary_managed_system_id: '40000000-0000-0000-0000-000000000004',
    evidence_count: 1,
  },
  target_type: 'task',
  target_id: '30000000-0000-0000-0000-000000000003',
  target_summary: {
    type: 'task',
    id: '30000000-0000-0000-0000-000000000003',
    display_id: 'TASK-1000',
    title: '쿼리 플랜 개선',
    status: 'backlog',
    priority: 'high',
    primary_managed_system_id: '40000000-0000-0000-0000-000000000004',
    assignee_actor_id: null,
    assignee_team_id: null,
    due_date: null,
  },
  relation_type: 'requested_task',
  visibility: 'internal_only',
  status: 'active',
  managed_system_id: '40000000-0000-0000-0000-000000000004',
  created_by: '50000000-0000-0000-0000-000000000005',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  visibility_state: 'allowed',
} as unknown as EntityLinkDto;

describe('EntityLinksInventoryTable identity', () => {
  it('uses user-facing language while loading entity links', () => {
    render(<EntityLinksInventoryTable items={[]} loading />);

    expect(screen.getByRole('rowgroup', { name: '연결 관계를 불러오는 중…' })).toBeInTheDocument();
    expect(screen.queryByText(/entity_links/)).not.toBeInTheDocument();
  });

  it('leads with endpoint display ids and keeps link/system/actor ids secondary', () => {
    render(<EntityLinksInventoryTable items={[ALLOWED_LINK]} />);

    const row = screen.getByRole('row', { name: /FIN-12/ });
    expect(row.textContent?.indexOf('FIN-12')).toBeLessThan(
      row.textContent?.indexOf('TASK-1000') ?? -1,
    );
    expect(screen.queryByText('연결 관계 10000000')).not.toBeInTheDocument();
    expect(row.querySelectorAll('[data-entity-type]')).toHaveLength(2);
    expect(screen.getByText('시스템')).toBeInTheDocument();
    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
    expect(screen.queryByText('50000000')).not.toBeInTheDocument();
    expect(
      screen.queryByText('40000000', { selector: '.text-text-primary' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('50000000', { selector: '.text-text-primary' }),
    ).not.toBeInTheDocument();
  });

  it('shows creator login ID when display_name is blank and email is carried', () => {
    render(
      <EntityLinksInventoryTable
        items={[ALLOWED_LINK]}
        actorsById={{
          [ALLOWED_LINK.created_by]: { display_name: '', email: 'creator.ops@example.test' },
        }}
      />,
    );

    expect(screen.getByText('creator.ops')).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();
    expect(screen.queryByText('50000000')).not.toBeInTheDocument();
  });

  it('shows «…» while creator lookup is pending and keeps an already-known creator name', () => {
    const view = render(
      <EntityLinksInventoryTable
        items={[ALLOWED_LINK]}
        actorsPending
      />,
    );

    expect(screen.getByText('…')).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    view.rerender(
      <EntityLinksInventoryTable
        items={[ALLOWED_LINK]}
        actorsById={{ [ALLOWED_LINK.created_by]: { display_name: '알려진 생성자' } }}
        actorsPending
      />,
    );

    expect(screen.getByText('알려진 생성자')).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();
  });

  it('has no row checkbox: the list offers no selection or bulk action (#1368)', () => {
    render(<EntityLinksInventoryTable items={[ALLOWED_LINK]} />);

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('shows no endpoint identity for a hidden link', () => {
    const hidden: EntityLinkDto = {
      id: '10000000-0000-0000-0000-000000000001',
      source_type: 'finding',
      target_type: 'task',
      relation_type: 'requested_task',
      status: 'active',
      managed_system_id: '40000000-0000-0000-0000-000000000004',
      created_by: '50000000-0000-0000-0000-000000000005',
      created_at: '2026-07-10T00:00:00.000Z',
      updated_at: '2026-07-10T00:00:00.000Z',
      visibility_state: 'hidden',
    };

    render(<EntityLinksInventoryTable items={[hidden]} />);

    expect(screen.getByText('접근할 수 없는 항목')).toBeInTheDocument();
    expect(screen.queryByText('FIN-12')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-1000')).not.toBeInTheDocument();
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });
});

describe('EntityLinksInventoryTable load-more focus continuity (#4819)', () => {
  /** The table as the screen draws it: the frame of the list places the control under it. */
  function PagedTable({ items, hasMore, loadingMore = false, onLoadMore }: { items: EntityLinkDto[]; hasMore: boolean; loadingMore?: boolean; onLoadMore: () => void }) {
    return (
      <ListFrame
        view={{ body: 'rows', error: null, retry: vi.fn(), paused: false, notice: null, more: { hasMore, loadingMore, failed: false, unavailable: false } }}
        more={{ label: '더 보기', onLoadMore }}
      >
        <EntityLinksInventoryTable items={items} hasMore={hasMore} />
      </ListFrame>
    );
  }
  const makeLink = (id: string, displayId: string): EntityLinkDto => ({
    ...ALLOWED_LINK,
    id,
    source_summary: {
      ...(ALLOWED_LINK as unknown as { source_summary: Record<string, unknown> }).source_summary,
      display_id: displayId,
    },
  } as unknown as EntityLinkDto);

  it('uses aria-disabled with a click guard while loadingMore is true', () => {
    const onLoadMore = vi.fn();
    render(
      <PagedTable
        items={[ALLOWED_LINK]}
        hasMore
        loadingMore
        onLoadMore={onLoadMore}
      />,
    );

    const button = screen.getByRole('button', { name: '불러오는 중…' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('keeps the focus on 더 보기 after the last page, also when the page before it was empty', () => {
    const onLoadMore = vi.fn();
    const added1 = makeLink('10000000-0000-0000-0000-000000000002', 'FIN-13');
    const added2 = makeLink('10000000-0000-0000-0000-000000000003', 'FIN-14');
    const view = render(
      <PagedTable
        items={[ALLOWED_LINK]}
        hasMore
        loadingMore={false}
        onLoadMore={onLoadMore}
      />,
    );

    const button = screen.getByRole('button', { name: '더 보기' });
    button.focus();
    expect(document.activeElement).toBe(button);

    view.rerender(
      <PagedTable
        items={[ALLOWED_LINK]}
        hasMore
        loadingMore
        onLoadMore={onLoadMore}
      />,
    );
    expect(document.activeElement).toBe(button);

    view.rerender(
      <PagedTable
        items={[ALLOWED_LINK, added1, added2]}
        hasMore={false}
        loadingMore={false}
        onLoadMore={onLoadMore}
      />,
    );

    const rows = within(screen.getByRole('rowgroup', { name: '연결 관계 목록' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');

    view.rerender(<PagedTable items={[]} hasMore onLoadMore={onLoadMore} />);
    expect(document.activeElement).toBe(button);
    view.rerender(<PagedTable items={[added1]} hasMore={false} onLoadMore={onLoadMore} />);
    expect(document.activeElement).toBe(button);
  });

  it('does not steal focus if the user moved focus elsewhere before the last page arrives', () => {
    const onLoadMore = vi.fn();
    const added1 = makeLink('10000000-0000-0000-0000-000000000002', 'FIN-13');
    const view = render(
      <>
        <button type="button">outside</button>
        <PagedTable
          items={[ALLOWED_LINK]}
          hasMore
          loadingMore
          onLoadMore={onLoadMore}
        />
      </>,
    );

    const loadMore = screen.getByRole('button', { name: '불러오는 중…' });
    const outside = screen.getByRole('button', { name: 'outside' });
    loadMore.focus();
    outside.focus();
    expect(document.activeElement).toBe(outside);

    view.rerender(
      <>
        <button type="button">outside</button>
        <PagedTable
          items={[ALLOWED_LINK, added1]}
          hasMore={false}
          loadingMore={false}
          onLoadMore={onLoadMore}
        />
      </>,
    );

    expect(document.activeElement).toBe(outside);
  });
});
