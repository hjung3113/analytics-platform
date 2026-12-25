import { vocDetailEnvelopeSchema } from '@ap/feature-shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: vi.fn(),
}));
vi.mock('../../../../../lib/cross-system/useManagedSystem', () => ({ useManagedSystem: vi.fn() }));

import { useMeBridge } from '../../../../../lib/api/me';
import { useManagedSystem } from '../../../../../lib/cross-system/useManagedSystem';
import { IdentityMetadataStrip, IdentitySection } from '../IdentitySection';
import { DETAIL_ENVELOPE, ME_RESPONSE, OTHER_ACTOR_ID } from './_fixtures';

beforeEach(() => {
  vi.mocked(useManagedSystem).mockReturnValue(null);
  vi.mocked(useMeBridge).mockReturnValue({ data: ME_RESPONSE } as ReturnType<typeof useMeBridge>);
});

describe('<IdentitySection>', () => {
  it('renders the VOC title', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} />);
    expect(screen.getByText('테스트 VOC 제목')).toBeInTheDocument();
  });

  it('renders ReporterStatusBadge', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} />);
    // ReporterStatusBadge renders Korean label '접수됨' for 'received'
    expect(screen.getByText('접수됨')).toBeInTheDocument();
  });

  it('does NOT render SeverityBadge in the title group', () => {
    render(<IdentitySection voc={{ ...DETAIL_ENVELOPE, severity: 'high' }} />);
    // Severity must not appear in the title block per .review/title-reference.png.
    expect(screen.queryByText('높음')).not.toBeInTheDocument();
  });

  it('keeps Managed System and source chips while omitting severity and Analytics Area', () => {
    vi.mocked(useManagedSystem).mockReturnValue({
      id: DETAIL_ENVELOPE.primary_managed_system_id,
      name: '운영 시스템',
      mark: 'bg-entity-icon-task',
      archived: false,
    });
    render(
      <IdentityMetadataStrip
        voc={{ ...DETAIL_ENVELOPE, severity: 'high', analytics_area_id: 'area-1' }}
      />,
    );
    expect(screen.getByText('운영 시스템')).toBeInTheDocument();
    expect(screen.getByText('직접 사용')).toBeInTheDocument();
    expect(screen.queryByText('높음')).not.toBeInTheDocument();
    expect(screen.queryByText('Analytics Area')).not.toBeInTheDocument();
  });

  it('renders the reporter and compact local time in the metadata row', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} />);
    expect(screen.queryByText('제출자')).not.toBeInTheDocument();
    expect(screen.queryByText('제출 시각')).not.toBeInTheDocument();
    expect(screen.getByText('김개발')).toBeInTheDocument();
    expect(screen.getByText(`summary:${DETAIL_ENVELOPE.created_at}`)).toHaveAttribute('datetime', DETAIL_ENVELOPE.created_at);
  });

  it('shows resolved reporter display_name when reporter_id does not match me', () => {
    render(
      <IdentitySection
        voc={{ ...DETAIL_ENVELOPE, reporter_id: OTHER_ACTOR_ID }}
        reporterDisplayName="박운영"
      />,
    );
    expect(screen.getByText('박운영')).toBeInTheDocument();
    expect(screen.queryByText(`Actor ${OTHER_ACTOR_ID.slice(0, 8)}`)).not.toBeInTheDocument();
  });

  it('uses the glossary unknown-user label when the reporter name is unresolved', () => {
    render(<IdentitySection voc={{ ...DETAIL_ENVELOPE, reporter_id: OTHER_ACTOR_ID }} />);

    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
  });

  it('omits Analytics Area from the metadata strip', () => {
    render(
      <IdentityMetadataStrip
        voc={{ ...DETAIL_ENVELOPE, analytics_area_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }}
      />,
    );
    expect(screen.queryByText('Analytics Area')).not.toBeInTheDocument();
  });
});

it('omits severity metadata for a schema-parsed reporter detail', () => {
  const { severity: _hidden, ...wire } = DETAIL_ENVELOPE;
  const voc = vocDetailEnvelopeSchema.parse({
    ...wire,
    id: OTHER_ACTOR_ID,
    primary_managed_system_id: OTHER_ACTOR_ID,
  });
  const { container } = render(<IdentityMetadataStrip voc={voc} />);
  expect(container.querySelector('[data-severity]')).toBeNull();
  expect(screen.queryByText('높음')).not.toBeInTheDocument();
});

describe('<IdentitySection> slot title (#1168 C-1)', () => {
  it('renders the title block by default (the full-page body keeps it)', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} />);

    expect(screen.getByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeInTheDocument();
    expect(screen.getByText('접수됨')).toBeInTheDocument();
    expect(screen.getByText(`summary:${DETAIL_ENVELOPE.created_at}`)).toBeInTheDocument();
  });

  it('omits the title when the host header shows it and keeps the status · reporter · time row', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} titleInHeader />);

    expect(screen.queryByRole('heading', { name: DETAIL_ENVELOPE.title })).toBeNull();
    expect(screen.queryByText(DETAIL_ENVELOPE.title)).toBeNull();
    expect(screen.getByText('접수됨')).toBeInTheDocument();
    expect(screen.getByText('김개발')).toBeInTheDocument();
    expect(screen.getByText(`summary:${DETAIL_ENVELOPE.created_at}`)).toBeInTheDocument();
  });
});

describe('<IdentityMetadataStrip> as text (#4765)', () => {
  it.each([[false, '운영 시스템'], [true, '운영 시스템 (보관됨)']])('writes the system and source without a border (archived=%s)', (archived, name) => {
    vi.mocked(useManagedSystem).mockReturnValue({ id: 'ms', name: '운영 시스템', mark: 'red', archived });
    const { container } = render(<IdentityMetadataStrip voc={DETAIL_ENVELOPE} />);
    expect(container).toHaveTextContent(new RegExp(`^${name.replace(/[()]/g, '\\$&')} 직접 사용$`));
    expect(container.querySelector('[class*="border"]')).toBeNull();
  });
  it('keeps the status badge at the top filled', () => {
    render(<IdentitySection voc={DETAIL_ENVELOPE} />);
    expect(screen.getByText('접수됨')).toHaveClass('bg-(--status-badge-tint)');
  });
});
