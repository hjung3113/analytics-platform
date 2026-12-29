import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/cross-system/useMentionLabelResolver', () => ({
  useMentionLabelResolver: () => () => null,
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: vi.fn(),
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichContentRenderer: () => <div data-testid="rce" />,
  };
});

import { MenuQueryHost } from '../../../../../lib/host/MenuQueryHost';
import { useMeBridge } from '../../../../../lib/api/me';
import type { ConversationEntry } from '@ap/feature-shared';
import { TimelineEntry } from '../TimelineEntry';
import { ME_RESPONSE } from './_fixtures';

beforeEach(() => {
  vi.mocked(useMeBridge).mockReturnValue({ data: ME_RESPONSE } as ReturnType<typeof useMeBridge>);
});

const BASE: Omit<ConversationEntry, 'kind' | 'visibility'> = {
  id: 'e-1',
  actor_id: 'actor-99',
  body_rich_content: {},
  created_at: '2026-05-01T00:00:00Z',
  // PLAN-22 §Bug-2 (2026-05-22): per-entry linked attachments — default empty.
  attachments: [],
};

describe('<TimelineEntry>', () => {
  it('uses the host feed notation for the timestamp and its title', () => {
    const entry = <TimelineEntry entry={{ ...BASE, kind: 'public_update', visibility: 'public' }} />;
    const { rerender } = render(entry);
    const timestamp = screen.getByText(`feed:${BASE.created_at}`, { selector: 'time' });
    expect(timestamp).toHaveAttribute('datetime', BASE.created_at);
    expect(timestamp).toHaveAttribute('title', `title:${BASE.created_at}`);

    rerender(<MenuQueryHost>{entry}</MenuQueryHost>);
    const unavailable = screen.getByText('—', { selector: 'time' });
    expect(unavailable).toHaveAttribute('datetime', BASE.created_at);
    expect(unavailable).not.toHaveAttribute('title');
  });

  it('draws the focus ring beside the content, not over the kind badge, and inside the entry vertically', () => {
    const { container } = render(<TimelineEntry entry={{ ...BASE, kind: 'reporter_reply', visibility: 'reporter' }} />);
    const root = container.firstElementChild;
    expect(root).toHaveClass(
      'relative',
      'focus-visible:after:absolute',
      'focus-visible:after:inset-y-0',
      'focus-visible:after:-inset-x-1.5',
      'focus-visible:after:pointer-events-none',
      'focus-visible:after:ring-2',
      'focus-visible:after:ring-inset',
      'focus-visible:after:ring-focus-ring',
    );
    // The entry itself keeps no ring and no side padding, so its text, badge and divider stay where they are.
    expect(root?.className).not.toMatch(/(^|\s)(focus-visible:ring-|-?[mp]x-)/);
  });

  it('renders "담당자 답변" kind chip', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'public_update', visibility: 'public' };
    render(<TimelineEntry entry={entry} />);
    expect(screen.getByText('담당자 답변')).toBeInTheDocument();
  });

  it('renders "신고자 답글" kind chip', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'reporter_reply', visibility: 'reporter' };
    render(<TimelineEntry entry={entry} />);
    expect(screen.getByText('신고자 답글')).toBeInTheDocument();
  });

  it('renders "내부 코멘트" kind chip', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'internal_comment', visibility: 'internal' };
    render(<TimelineEntry entry={entry} />);
    expect(screen.getByText('내부 코멘트')).toBeInTheDocument();
  });

  it('renders resolved actor display_name instead of an Actor id stub', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'public_update', visibility: 'public' };
    render(<TimelineEntry entry={entry} actorDisplayName="박운영" />);
    expect(screen.getByText('박운영')).toBeInTheDocument();
    expect(screen.queryByText(`Actor ${BASE.actor_id.slice(0, 8)}`)).not.toBeInTheDocument();
  });

  // #4085: unresolved conversation actors draw the empty dashed circle with «이름 확인 불가».
  it('falls back to 이름 확인 불가 with an empty dashed circle when the actor name cannot be resolved', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'public_update', visibility: 'public' };
    const { container } = render(<TimelineEntry entry={entry} />);
    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
    expect(container.querySelector('.border-dashed')).not.toBeNull();
  });

  it('uses the signed-in actor passed as meActor when the entry is theirs and no name was resolved', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'reporter_reply', visibility: 'reporter' };
    render(<TimelineEntry entry={entry} meActor={{ id: BASE.actor_id, display_name: '김제출' }} />);
    expect(screen.getByText('김제출')).toBeInTheDocument();
  });

  it('renders status transition pair when both status fields present', () => {
    const entry: ConversationEntry = {
      ...BASE,
      kind: 'public_update',
      visibility: 'public',
      reporter_facing_status_before: 'received',
      reporter_facing_status_after: 'reviewing',
    };
    render(<TimelineEntry entry={entry} />);
    // ReporterStatusBadge renders Korean labels: '접수됨' for received, '검토 중' for reviewing
    expect(screen.getByText('접수됨')).toBeInTheDocument();
    expect(screen.getByText('검토 중')).toBeInTheDocument();
    // Separator arrow
    expect(screen.getByText('→')).toBeInTheDocument();
  });

  // #2531: a body-only answer stores before = after; the reporter read «접수됨 → 접수됨».
  it('shows «답변 추가 · 상태 그대로» with one badge when the status did not change', () => {
    const entry: ConversationEntry = {
      ...BASE,
      kind: 'public_update',
      visibility: 'public',
      reporter_facing_status_before: 'received',
      reporter_facing_status_after: 'received',
    };
    render(<TimelineEntry entry={entry} />);
    expect(screen.queryByText('→')).not.toBeInTheDocument();
    expect(screen.getAllByText('접수됨')).toHaveLength(1);
    expect(screen.getByText('답변 추가 · 상태 그대로')).toBeInTheDocument();
  });

  it('does NOT render status transition when fields are absent', () => {
    const entry: ConversationEntry = { ...BASE, kind: 'public_update', visibility: 'public' };
    render(<TimelineEntry entry={entry} />);
    expect(screen.queryByText('→')).not.toBeInTheDocument();
  });

  // ── PLAN-22 §Bug-2 (2026-05-22): per-entry attachment chips ────────────────
  describe('attachment chips', () => {
    const ATT = {
      id: 'bbbb2222-0000-4000-8000-000000000001',
      name: 'log.txt',
      size_bytes: 512,
      mime_type: 'text/plain',
      uploaded_by_actor_id: '00000000-0000-4000-8000-000000000099',
      created_at: '2026-05-22T10:00:00.000Z',
      linked_at: '2026-05-22T10:00:00.000Z',
    };

    it('public_update entry with linked attachments renders chip(s)', () => {
      const entry: ConversationEntry = {
        ...BASE,
        kind: 'public_update',
        visibility: 'public',
        attachments: [ATT],
      };
      render(<TimelineEntry entry={entry} />);
      expect(screen.getByTestId('attachment-chip')).toBeInTheDocument();
      expect(screen.getByText('log.txt')).toBeInTheDocument();
    });

    it('internal_comment entry renders chips', () => {
      const entry: ConversationEntry = {
        ...BASE,
        kind: 'internal_comment',
        visibility: 'internal',
        attachments: [ATT],
      };
      render(<TimelineEntry entry={entry} />);
      expect(screen.getByTestId('attachment-chip')).toBeInTheDocument();
    });

    it('reporter_reply entry renders chips', () => {
      const entry: ConversationEntry = {
        ...BASE,
        kind: 'reporter_reply',
        visibility: 'reporter',
        attachments: [ATT],
      };
      render(<TimelineEntry entry={entry} />);
      expect(screen.getByTestId('attachment-chip')).toBeInTheDocument();
    });

    it('entry with empty attachments[] renders no chips', () => {
      const entry: ConversationEntry = {
        ...BASE,
        kind: 'public_update',
        visibility: 'public',
        attachments: [],
      };
      render(<TimelineEntry entry={entry} />);
      expect(screen.queryByTestId('attachment-chip')).not.toBeInTheDocument();
    });
  });
});
