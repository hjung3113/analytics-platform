// #4694 — where the staff detail shows the screen a VOC was filed from.
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { DETAIL_ENVELOPE, ME_RESPONSE, makeEmptyActorDirectory } from './_fixtures';
import { VocDetailBody, type VocDetailRegionLayout } from '../VocDetailBody';
import type { DetailCloseGuard } from '../useDetailCloseGuard';

vi.mock('../useVocDetailPanelController', () => ({
  useVocDetailPanelController: () => ({
    scrollRef: { current: null },
    ...makeEmptyActorDirectory(),
    ownerTeamName: null,
    analyticsAreasById: new Map(),
    canOpenTrailNode: () => false,
  }),
}));
vi.mock('../IdentitySection', () => ({
  IdentitySection: () => null,
  IdentityMetadataStrip: () => <p>Source context</p>,
}));
vi.mock('../TriageBlock', () => ({ TriageBlock: () => null }));
vi.mock('../NoFollowUpSection', () => ({ NoFollowUpSection: () => <p>No follow-up decision</p> }));
vi.mock('../LinkedExecutionSection', () => ({ LinkedExecutionSection: () => null }));
vi.mock('../LinkedEntityTrailSection', () => ({
  LinkedEntityTrailSection: () => null,
  hasVisibleFollowUp: () => false,
}));
vi.mock('../ConversationTimeline', () => ({ ConversationTimeline: () => null }));
vi.mock('../ComposerSection', () => ({ ComposerSection: () => null }));
vi.mock('../PublicUpdateReviewModal', () => ({ PublicUpdateReviewModal: () => null }));
vi.mock('../../../../cross-system/create-finding/CreateFindingModal', () => ({ CreateFindingModal: () => null }));

const OLD_BLOCK = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '화면 정보' }] }],
};
const FILED: VocDetailEnvelope = {
  ...DETAIL_ENVELOPE,
  screen_context: {
    screen: '사이클타임',
    items: Array.from({ length: 8 }, (_, i) => ({ label: `조건 ${i}`, value: `값 ${i}` })),
    path: '/mars/cycle-time',
  },
};
const regions = ({ regions: { body } }: VocDetailRegionLayout) => <main>{body}</main>;

const body = (voc: VocDetailEnvelope, renderRegions?: typeof regions) => (
  <VocDetailBody
    voc={voc}
    vocId={voc.id}
    me={ME_RESPONSE}
    closeGuard={{ dirtyConfirmOpen: false } as unknown as DetailCloseGuard}
    isReporterOnOwnVoc={false}
    canRenderAllowedTask
    {...(renderRegions ? { renderRegions } : {})}
  />
);
const follows = (first: Element, second: Element) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

it.each([['standalone', undefined], ['regions', regions]])(
  'shows the section in the description part, below the source chips (%s)',
  (_name, renderRegions) => {
    render(body(FILED, renderRegions));
    const heading = screen.getByRole('heading', { name: '화면 정보' });
    expect(heading.closest('[data-anchor]')).toHaveAttribute('data-anchor', 'description');
    expect(follows(screen.getByText('Source context'), heading)).toBe(true);
    expect(follows(heading, screen.getByText('No follow-up decision'))).toBe(true);
  },
);

it('leaves an old VOC with the block in its text as it is', () => {
  render(body({ ...DETAIL_ENVELOPE, screen_context: null, description_rich_content: OLD_BLOCK }));
  expect(screen.getAllByText('화면 정보')).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: '화면 정보' })).toBeNull();
});

it('keeps the opened list over a re-read and starts folded for another VOC', async () => {
  const { rerender } = render(body(FILED));
  await userEvent.click(screen.getByRole('button', { name: '조건 더 보기' }));
  rerender(body({ ...FILED, updated_at: '2026-05-02T00:00:00Z' }));
  expect(screen.getByRole('button', { name: '접기' })).toBeInTheDocument();
  rerender(body({ ...FILED, id: '00000000-0000-4000-8000-000000000012' }));
  expect(screen.getByRole('button', { name: '조건 더 보기' })).toBeInTheDocument();
});
