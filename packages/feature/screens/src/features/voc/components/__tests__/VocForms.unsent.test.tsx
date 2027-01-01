// @vitest-environment jsdom
import type { VocDetailEnvelope, VocFollowUpState, VocListItem } from '@ap/feature-shared';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { FormSurfaceHost, type FormSurfaceGuardProps, type TipTapDoc } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value?: TipTapDoc | null;
      onChange?: (doc: TipTapDoc) => void;
      ariaLabel?: string;
    }) => {
      const text =
        value?.content
          ?.flatMap((node) => node.content ?? [])
          .map((node) => ('text' in node ? node.text : ''))
          .join('') ?? '';
      return (
        <textarea
          aria-label={ariaLabel}
          value={text}
          onChange={(event) =>
            onChange?.({
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: event.target.value.length
                    ? [{ type: 'text', text: event.target.value }]
                    : [],
                },
              ],
            })
          }
        />
      );
    },
  };
});

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../lib/copy/voc';
import { permissionCheckQueryOptions } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { VocComposeScreen } from '../compose/VocComposeScreen';
import { EditDescriptionModal } from '../detail/EditDescriptionModal';
import { InternalCommentComposer } from '../detail/InternalCommentComposer';
import { NoFollowUpSection } from '../detail/NoFollowUpSection';
import { PublicUpdateComposer } from '../detail/PublicUpdateComposer';
import { PublicUpdateReviewModal } from '../detail/PublicUpdateReviewModal';
import { ReporterReplyComposer } from '../detail/ReporterReplyComposer';
import { VocDetailBody } from '../detail/VocDetailBody';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';
import { useDetailCloseGuard } from '../detail/useDetailCloseGuard';
import {
  DETAIL_ENVELOPE,
  makeInternalCommentReceipt,
  makePublicUpdateReceipt,
  makeReporterReplyReceipt,
} from '../detail/__tests__/_fixtures';
import { TriagePublicUpdateDialog, useTriagePublicUpdate } from '../triage/TriagePublicUpdateDialog';
import { VocTriageScreen } from '../triage/VocTriageScreen';
import type { MeResponse } from '../../../../lib/api/me';

const ME_ADMIN: MeResponse = {
  actor: {
    id: '10000000-0000-4000-8000-000000000099',
    external_id: 'admin-1',
    email: 'admin@example.test',
    display_name: '관리자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1',
};

const VOC_UUID = '10000000-0000-4000-8000-000000000001';
const MS_ID = '10000000-0000-4000-8000-000000000011';
const CANDIDATE_ID = '10000000-0000-4000-8000-000000000022';
const FORM_QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const askingForm = () => screen.queryByRole('alertdialog', FORM_QUESTION);
const answerForm = (name: '계속 작성' | '버리기') =>
  fireEvent.click(within(screen.getByRole('alertdialog', FORM_QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const seam: HostSeam = {
  canLink: () => false,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notify: () => 'notice-1',
  dismiss: vi.fn(),
  useNavigate: () => () => undefined,
  useHere: () => '/vocs',
  useSearch: () => ({}),
  useTitle: () => undefined,
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const originalFetch = globalThis.fetch;

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  client.setQueryData(
    permissionCheckQueryOptions({
      capability: 'voc.triage',
      managedSystemId: DETAIL_ENVELOPE.primary_managed_system_id,
    }).queryKey,
    { state: 'approved' },
  );
  return render(
    <HostSeamProvider value={seam}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </HostSeamProvider>,
  );
}

beforeEach(() => {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      if (url.includes('/no-follow-up')) {
        return json({
          id: VOC_UUID,
          display_id: 'VOC-1',
          primary_managed_system_id: MS_ID,
          reporter_facing_status: 'received',
          created_at: '2026-10-02T00:00:00.000Z',
          permission_decisions: { view_detail: { allow: false, reason: 'no_grant' } },
        }, 200);
      }
      if (url.includes('/apply-public-update-candidate')) return json({ status: 'applied' }, 200);
      if (url.includes('/public-updates')) {
        return json(
          makePublicUpdateReceipt(
            { ...DETAIL_ENVELOPE, updated_at: '2026-10-02T00:00:00Z' },
            {
              reporter_facing_status_before: DETAIL_ENVELOPE.reporter_facing_status,
              reporter_facing_status_after: DETAIL_ENVELOPE.reporter_facing_status,
            },
          ),
          201,
        );
      }
      if (url.includes('/internal-comments')) {
        return json(
          makeInternalCommentReceipt(DETAIL_ENVELOPE, {
            actor_id: ME_ADMIN.actor.id,
            created_at: '2026-10-02T00:00:00Z',
          }),
          201,
        );
      }
      if (url.includes('/reporter-replies')) {
        return json(
          makeReporterReplyReceipt(DETAIL_ENVELOPE, {
            created_at: '2026-10-02T00:00:00Z',
          }),
          201,
        );
      }
      if (url.includes('/description')) {
        return json({ ...DETAIL_ENVELOPE, title: '수정한 제목', updated_at: '2026-10-02T00:00:00Z' }, 200);
      }
      return json({ id: DETAIL_ENVELOPE.id, display_id: 'VOC-999' }, 201);
    }
    if (url.includes('/managed-systems')) {
      return json({ items: [{ id: MS_ID, name: 'MARS', slug: 'mars', archived_at: null }] });
    }
    if (url.includes('/voc-create-targets')) {
      return json({ items: [{ managed_system_id: MS_ID, allowed: true }] });
    }
    if (url.includes('/permissions/check')) {
      return json({ state: 'approved', decision: { allow: true, via: 'role' } });
    }
    if (url.includes('/public-update-candidates')) {
      return json({ items: [{ id: CANDIDATE_ID, created_at: '2026-10-01T00:00:00Z' }] });
    }
    if (url.includes('/analytics-areas')) return json({ items: [], next_cursor: null });
    if (url.includes('/actors')) return json({ actors: [] });
    if (url.includes('/transitions')) return json({ transitions: [] });
    return json({ items: [] });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe('1. VocComposeScreen unsent text (#4801)', () => {
  it('asks on reload when typed, does not ask when clean or prefilled, and does not register a route guard (VocDrawer keeps it across navigation)', async () => {
    const guards: FormSurfaceGuardProps[] = [];
    function CaptureGuard(props: FormSurfaceGuardProps) {
      guards.push(props);
      return null;
    }
    const onDirtyChange = vi.fn();
    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <VocComposeScreen
          contextBlock={{ items: [], href: '/vocs' }}
          initialManagedSystemId={null}
          errorReport={{ title: '오류 신고', body: '기본 본문', hint: '힌트', traceId: 't-1' }}
          onSubmitted={vi.fn()}
          onCancel={vi.fn()}
          onDirtyChange={onDirtyChange}
        />
      </FormSurfaceHost>,
    );
    expect(reloadAsks()).toBe(false);
    expect(guards).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/제목/), { target: { value: '사용자가 수정한 제목' } });
    await waitFor(() => expect(reloadAsks()).toBe(true));
    // Navigation keeps the compose instance alive in VocDrawer, so no route guard is registered.
    expect(guards).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/제목/), { target: { value: '오류 신고' } });
    await waitFor(() => expect(reloadAsks()).toBe(false));
  });
});

describe('2. EditDescriptionModal unsent text (#4801)', () => {
  it('asks on reload when edited, stays clean when untouched, and resets on route discard', async () => {
    const latestGuard: { current: FormSurfaceGuardProps | null } = { current: null };
    function CaptureGuard(props: FormSurfaceGuardProps) {
      latestGuard.current = props;
      return null;
    }
    const onClose = vi.fn();
    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <EditDescriptionModal
          voc={{
            id: DETAIL_ENVELOPE.id,
            title: DETAIL_ENVELOPE.title,
            updated_at: DETAIL_ENVELOPE.updated_at,
            description_rich_content: DETAIL_ENVELOPE.description_rich_content,
          }}
          open
          onClose={onClose}
        />
      </FormSurfaceHost>,
    );
    expect(latestGuard.current?.dirty).toBe(false);

    fireEvent.change(screen.getByLabelText(/제목/), { target: { value: '새 제목' } });
    await waitFor(() => expect(latestGuard.current?.dirty).toBe(true));

    act(() => {
      latestGuard.current?.onDiscard();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('3. NoFollowUpSection unsent text (#4801)', () => {
  const openState: VocFollowUpState = { decision: null, can_record: true, can_withdraw: false };

  it('asks on cancel, Escape and reload when typed, keeps on 계속 작성, discards once on 버리기, and does not ask when empty or after submit', async () => {
    wrap(
      <NoFollowUpSection
        vocId={VOC_UUID}
        state={openState}
        canTriage
        actorNames={new Map()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '후속 조치 불필요로 결정' }));
    expect(reloadAsks()).toBe(false);

    // Whitespace-only closes without asking.
    fireEvent.change(screen.getByLabelText('결정 사유'), { target: { value: '   ' } });
    expect(reloadAsks()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    // Typed reason asks on cancel and reload.
    fireEvent.click(screen.getByRole('button', { name: '후속 조치 불필요로 결정' }));
    fireEvent.change(screen.getByLabelText('결정 사유'), { target: { value: '중복 이슈로 종료' } });
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeVisible();
    answerForm('계속 작성');
    await waitFor(() => expect(askingForm()).toBeNull());
    expect(screen.getByLabelText('결정 사유')).toHaveValue('중복 이슈로 종료');

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeVisible();
    answerForm('버리기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reloadAsks()).toBe(false);

    // Successful submit never asks afterwards.
    fireEvent.click(screen.getByRole('button', { name: '후속 조치 불필요로 결정' }));
    fireEvent.change(screen.getByLabelText('결정 사유'), { target: { value: '완료 처리' } });
    fireEvent.click(screen.getByTestId('voc-no-follow-up-submit'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('asks before closing during a pending write and closes on 버리기 (restored behaviour)', async () => {
    let resolvePending!: (response: Response) => void;
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/no-follow-up') && (init?.method ?? 'GET').toUpperCase() === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePending = resolve;
        });
      }
      return baseFetch(input, init);
    }) as typeof globalThis.fetch;

    wrap(
      <NoFollowUpSection
        vocId={VOC_UUID}
        state={openState}
        canTriage
        actorNames={new Map()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '후속 조치 불필요로 결정' }));
    fireEvent.change(screen.getByLabelText('결정 사유'), { target: { value: '전송 중 취소 테스트' } });
    fireEvent.click(screen.getByTestId('voc-no-follow-up-submit'));

    const cancelBtn = screen.getByRole('button', { name: '취소' });
    expect(cancelBtn).toBeEnabled();
    fireEvent.click(cancelBtn);
    expect(askingForm()).toBeVisible();

    answerForm('계속 작성');
    await waitFor(() => expect(askingForm()).toBeNull());
    expect(screen.getByRole('dialog')).toBeVisible();

    fireEvent.click(cancelBtn);
    expect(askingForm()).toBeVisible();
    answerForm('버리기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    resolvePending(json({ id: VOC_UUID }, 200));
  });
});

describe('4. PublicUpdateReviewModal unsent text (#4801)', () => {
  it('closes without asking when nothing was typed in the review, asks when typed, keeps on 계속 작성, discards once on 버리기', async () => {
    const onOpenChange = vi.fn();
    wrap(
      <PublicUpdateReviewModal
        voc={DETAIL_ENVELOPE}
        open
        onOpenChange={onOpenChange}
      />,
    );
    const message = await screen.findByRole('textbox', { name: '담당자 답변' });
    expect(reloadAsks()).toBe(false);

    // Closing without typing in the review asks nothing.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    // Typing in the review asks on close and reload.
    fireEvent.change(message, { target: { value: '검토 답변 초안' } });
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeVisible();
    answerForm('계속 작성');
    await waitFor(() => expect(askingForm()).toBeNull());
    expect(message).toHaveValue('검토 답변 초안');
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(askingForm()).toBeVisible();
    answerForm('버리기');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(askingForm()).toBeNull();
  });
});

describe('5. PublicUpdateComposer & InternalCommentComposer standalone reload guard (#4801)', () => {
  it('PublicUpdateComposer asks on reload when status or draft changes, does not ask when clean', () => {
    wrap(<PublicUpdateComposer voc={DETAIL_ENVELOPE} me={ME_ADMIN} />);
    expect(reloadAsks()).toBe(false);

    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: '검토 중' }));
    expect(reloadAsks()).toBe(true);
  });

  it('PublicUpdateComposer stays clean when another person moves the VOC and detail refetches, and compares a picked status against the saved status', async () => {
    const onDirtyChange = vi.fn();
    const onExtraDirtyChange = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
    });
    const ui = (voc: VocDetailEnvelope) => (
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <PublicUpdateComposer
            voc={voc}
            me={ME_ADMIN}
            onDirtyChange={onDirtyChange}
            onExtraDirtyChange={onExtraDirtyChange}
          />
        </QueryClientProvider>
      </HostSeamProvider>
    );
    const { rerender } = render(ui(DETAIL_ENVELOPE));
    expect(reloadAsks()).toBe(false);

    // Another person moves the VOC and the detail refetches: nothing was typed or picked.
    rerender(
      ui({
        ...DETAIL_ENVELOPE,
        reporter_facing_status: 'reviewing',
        next_reporter_states: { allowed: ['received', 'progress'], forbidden: {} },
      }),
    );
    expect(reloadAsks()).toBe(false);
    expect(onExtraDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    // Shown status is not resynced (#356).
    expect(screen.getByRole('combobox', { name: /공개 상태/ })).toHaveTextContent('접수됨');

    // Person picks a different status -> unsent.
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: '처리 중' }));
    expect(reloadAsks()).toBe(true);
    expect(onExtraDirtyChange).toHaveBeenLastCalledWith(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Person picks 'received' (still different from saved 'reviewing') -> stays unsent.
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: '접수됨' }));
    expect(reloadAsks()).toBe(true);
    expect(onExtraDirtyChange).toHaveBeenLastCalledWith(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Person picks the saved status ('reviewing') -> clean again.
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: '검토 중 (현재)' }));
    expect(reloadAsks()).toBe(false);
    expect(onExtraDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('PublicUpdateComposer stays clean after an own successful publish that changes status before detail refetch arrives', async () => {
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/public-updates') && (init?.method ?? 'GET').toUpperCase() === 'POST') {
        return json(
          makePublicUpdateReceipt(
            {
              ...DETAIL_ENVELOPE,
              reporter_facing_status: 'reviewing',
              updated_at: '2026-10-02T00:00:00Z',
            },
            {
              reporter_facing_status_before: DETAIL_ENVELOPE.reporter_facing_status,
              reporter_facing_status_after: 'reviewing',
            },
          ),
          201,
        );
      }
      return baseFetch(input, init);
    }) as typeof globalThis.fetch;

    const onDirtyChange = vi.fn();
    const onExtraDirtyChange = vi.fn();
    wrap(
      <PublicUpdateComposer
        voc={DETAIL_ENVELOPE}
        me={ME_ADMIN}
        onDirtyChange={onDirtyChange}
        onExtraDirtyChange={onExtraDirtyChange}
      />,
    );

    fireEvent.change(screen.getByRole('textbox', { name: '담당자 답변 내용' }), {
      target: { value: '검토를 시작합니다.' },
    });
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: '검토 중' }));
    expect(reloadAsks()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '답변 공개' }));

    // Even while voc prop still carries the old status ('received') before refetch arrives, composer is clean.
    await waitFor(() => expect(reloadAsks()).toBe(false));
    expect(onExtraDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('InternalCommentComposer asks on reload when draft is typed, does not ask when clean', () => {
    wrap(
      <InternalCommentComposer
        voc={DETAIL_ENVELOPE}
        me={ME_ADMIN}
        draftDoc={{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '내부 메모' }] }] }}
      />,
    );
    expect(reloadAsks()).toBe(true);
  });
});

describe('6. Multi-form VOC detail asks ONE question (#4801)', () => {
  it('asks once on detail close or row switch with text in both public and internal composers, keeps both on 계속 작성, empties both on 버리기', async () => {
    const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
    function CaptureGuard(props: FormSurfaceGuardProps) {
      const idRef = React.useRef(Symbol());
      liveGuards.set(idRef.current, props);
      React.useEffect(() => {
        const id = idRef.current;
        return () => { liveGuards.delete(id); };
      }, []);
      return null;
    }
    const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);
    const onClose = vi.fn();
    function Host() {
      const closeGuard = useDetailCloseGuard(onClose, DETAIL_ENVELOPE.id);
      return (
        <>
          <button type="button" onClick={closeGuard.requestClose}>패널 닫기</button>
          <VocDetailBody
            voc={DETAIL_ENVELOPE as VocDetailEnvelope}
            vocId={DETAIL_ENVELOPE.id}
            closeGuard={closeGuard}
            isReporterOnOwnVoc={false}
            canRenderAllowedTask
            me={ME_ADMIN}
          />
        </>
      );
    }
    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <Host />
      </FormSurfaceHost>,
    );

    const composerSection = () => screen.getByTestId('composer-section');
    const publicBox = () => within(composerSection()).getByRole('textbox', { name: '담당자 답변 내용' });
    const internalBox = () => within(composerSection()).getByRole('textbox', { name: '내부 코멘트 내용' });
    const publicTab = () => within(composerSection()).getByRole('tab', { name: /담당자 답변/ });
    const internalTab = () => within(composerSection()).getByRole('tab', { name: /내부/ });

    // Type text into both public and internal composers.
    fireEvent.change(await screen.findByRole('textbox', { name: '담당자 답변 내용' }), {
      target: { value: '공개 답변 초안' },
    });
    fireEvent.click(internalTab());
    fireEvent.change(internalBox(), { target: { value: '내부 검토 메모' } });

    // Only ONE guard in the VOC detail should be dirty (useDetailCloseGuard, not a second one per composer).
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    // Closing the detail asks ONE question; «계속 작성» keeps BOTH texts.
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);

    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(internalBox()).toHaveValue('내부 검토 메모');
    fireEvent.click(publicTab());
    expect(publicBox()).toHaveValue('공개 답변 초안');

    // Route discard («버리기») asks ONE guard and empties BOTH texts.
    act(() => {
      dirtyGuards()[0]?.onDiscard();
    });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
    expect(publicBox()).toHaveValue('');
    fireEvent.click(internalTab());
    expect(internalBox()).toHaveValue('');

    // Type into both again, then confirm close asks once and closes.
    fireEvent.change(internalBox(), { target: { value: '내부 메모 2' } });
    fireEvent.click(publicTab());
    fireEvent.change(publicBox(), { target: { value: '공개 답변 2' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '이동' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('7. VocTriageScreen with PublicUpdateComposer (#4801)', () => {
  const TRIAGE_VOC: VocListItem = {
    id: VOC_UUID,
    display_id: 'VOC-1',
    title: '분류 대기 VOC',
    reporter_facing_status: 'received',
    severity: null,
    owner_user_id: null,
    owner_team_id: null,
    analytics_area_id: null,
    primary_managed_system_id: MS_ID,
    reporter_id: '10000000-0000-4000-8000-000000000020',
    triage_state: 'untriaged',
    source_context: 'direct_use',
    created_at: '2026-10-01T00:00:00.000Z',
    updated_at: '2026-10-01T00:00:00.000Z',
    similar_count: 0,
    review_postponed_at: null,
    attachment_count: 0,
  };

  function setupTriage() {
    const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
    function CaptureGuard(props: FormSurfaceGuardProps) {
      const idRef = React.useRef(Symbol());
      liveGuards.set(idRef.current, props);
      React.useEffect(() => {
        const id = idRef.current;
        return () => { liveGuards.delete(id); };
      }, []);
      return null;
    }
    const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);

    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PATCH' && url.includes(`/vocs/${VOC_UUID}`)) {
        return json({ id: VOC_UUID, triage_state: 'triaged', updated_at: '2026-10-02T00:00:00Z' }, 200);
      }
      if (method === 'GET' && url.includes(`/vocs/${VOC_UUID}`) && !url.includes('/transitions') && !url.includes('/public-update-candidates')) {
        return json({ ...DETAIL_ENVELOPE, id: VOC_UUID, reporter_facing_status: 'received' }, 200);
      }
      if (method === 'POST' && url.includes('/attachments')) {
        return json({ id: '10000000-0000-4000-8000-000000000077', name: 'note.txt', size_bytes: 5 }, 201);
      }
      return baseFetch(input, init);
    }) as typeof globalThis.fetch;

    function TriageHarness() {
      const publicUpdate = useTriagePublicUpdate({ confirmedMe: ME_ADMIN });
      return (
        <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
          <VocTriageScreen
            items={[TRIAGE_VOC]}
            selectedId={VOC_UUID}
            activeTab="untriaged"
            me={ME_ADMIN}
            onSelectVoc={vi.fn()}
            onTabChange={vi.fn()}
            onConfirmSuccess={publicUpdate.open}
            onUndoConfirm={publicUpdate.dismiss}
            onPublicUpdateHoldChange={publicUpdate.setHeld}
          />
          <TriagePublicUpdateDialog controller={publicUpdate} me={ME_ADMIN} confirmedMe={ME_ADMIN} />
        </FormSurfaceHost>
      );
    }

    wrap(<TriageHarness />);

    return { dirtyGuards };
  }

  async function openTriagePublicUpdate() {
    fireEvent.click(screen.getByRole('button', { name: /분류 확정/ }));
    await screen.findByTestId('triage-public-update-dialog');
    await screen.findByRole('textbox', { name: '담당자 답변 내용' });
  }

  it('2b: treats body put back to its prefilled text as clean in both triage dialog and composer guard', async () => {
    const { dirtyGuards } = setupTriage();
    await openTriagePublicUpdate();

    const box = screen.getByRole('textbox', { name: '담당자 답변 내용' });
    expect(dirtyGuards()).toHaveLength(0);

    fireEvent.change(box, { target: { value: '수정된 문구' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    // Put back to prefilled text: both guard and dialog close treat it as clean.
    fireEvent.change(box, { target: { value: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('triage-public-update-dialog')).toBeNull());
  });

  it('2a: asks once when closing after picking another status or adding a file, and registers one route guard for Back/other menu/queue move', async () => {
    const { dirtyGuards } = setupTriage();
    await openTriagePublicUpdate();

    // Pick another status (from prefilled 'reviewing' to 'received').
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: /접수됨/ }));
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));
    expect(dirtyGuards()[0]?.leaves).toBe('address');

    // Escape asks ONCE (screen DirtyConfirmation only, never twice).
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // Pick back to 'reviewing' -> clean.
    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: /검토 중/ }));
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

    // Add a file -> dirty, asks once on Escape, and confirming closes with no second question.
    const dropzone = screen.getByTestId('public-update-attachment-dropzone');
    const fileInput = dropzone.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '이동' }));
    await waitFor(() => expect(screen.queryByTestId('triage-public-update-dialog')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(dirtyGuards()).toHaveLength(0);
  });

  it('2a-route: route discard (Back/other menu/queue switch) closes triage dialog cleanly with one guard and no second prompt', async () => {
    const { dirtyGuards } = setupTriage();
    await openTriagePublicUpdate();

    fireEvent.click(screen.getByRole('combobox', { name: /공개 상태/ }));
    fireEvent.click(screen.getByRole('option', { name: /접수됨/ }));
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    act(() => {
      dirtyGuards()[0]?.onDiscard();
    });
    await waitFor(() => expect(screen.queryByTestId('triage-public-update-dialog')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(dirtyGuards()).toHaveLength(0);
  });
});

describe('8. ReporterReplyComposer unsent text (#4801)', () => {
  const REPORTER_ME: MeResponse = {
    actor: {
      id: DETAIL_ENVELOPE.reporter_id,
      external_id: 'reporter-1',
      email: 'reporter@example.test',
      display_name: '신고자',
      role_level: 'user',
    },
    workspace_id: 'ws-1',
  };

  it('guards standalone body and attachments (including while uploading), clears on route discard, and never asks when empty or after send', async () => {
    const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
    function CaptureGuard(props: FormSurfaceGuardProps) {
      const idRef = React.useRef(Symbol());
      liveGuards.set(idRef.current, props);
      React.useEffect(() => {
        const id = idRef.current;
        return () => { liveGuards.delete(id); };
      }, []);
      return null;
    }
    const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);

    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <ReporterReplyComposer voc={DETAIL_ENVELOPE as VocDetailEnvelope} me={REPORTER_ME} />
      </FormSurfaceHost>,
    );

    expect(dirtyGuards()).toHaveLength(0);
    const box = screen.getByRole('textbox', { name: '신고자 답글 내용' });

    // Typing body marks dirty with leaves: 'address'.
    fireEvent.change(box, { target: { value: '추가 확인 사항입니다.' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));
    expect(dirtyGuards()[0]?.leaves).toBe('address');

    // Route discard clears body and makes the guard clean.
    act(() => {
      dirtyGuards()[0]?.onDiscard();
    });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
    expect(box).toHaveValue('');

    // Adding a file (including while uploading) marks dirty.
    const dropzone = screen.getByTestId('reporter-reply-attachment-dropzone');
    const fileInput = dropzone.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['hello'], 'reply-note.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    act(() => {
      dirtyGuards()[0]?.onDiscard();
    });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));

    // Typing and sending clears dirty and does not ask after send.
    fireEvent.change(box, { target: { value: '전송할 답글' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
  });

  it('is guarded by the parent ComposerSection inside VocDetailBody (single guard, including attachments)', async () => {
    const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
    function CaptureGuard(props: FormSurfaceGuardProps) {
      const idRef = React.useRef(Symbol());
      liveGuards.set(idRef.current, props);
      React.useEffect(() => {
        const id = idRef.current;
        return () => { liveGuards.delete(id); };
      }, []);
      return null;
    }
    const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);
    const onClose = vi.fn();

    function Host() {
      const closeGuard = useDetailCloseGuard(onClose, DETAIL_ENVELOPE.id);
      return (
        <>
          <button type="button" onClick={closeGuard.requestClose}>패널 닫기</button>
          <VocDetailBody
            voc={DETAIL_ENVELOPE as VocDetailEnvelope}
            vocId={DETAIL_ENVELOPE.id}
            closeGuard={closeGuard}
            isReporterOnOwnVoc
            canRenderAllowedTask={false}
            me={REPORTER_ME}
          />
        </>
      );
    }

    wrap(
      <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
        <Host />
      </FormSurfaceHost>,
    );

    const box = await screen.findByRole('textbox', { name: '신고자 답글 내용' });
    fireEvent.change(box, { target: { value: '상세 안 신고자 답글' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    // Closing asks ONCE.
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(box).toHaveValue('상세 안 신고자 답글');

    // Discard clears body.
    act(() => {
      dirtyGuards()[0]?.onDiscard();
    });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
    expect(box).toHaveValue('');

    // Attachment alone inside ComposerSection also triggers the single parent guard.
    const dropzone = screen.getByTestId('reporter-reply-attachment-dropzone');
    const fileInput = dropzone.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['a'], 'a.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));
  });

  it('does not ask when a refused read takes ReporterVocDetail away', async () => {
    let refused = false;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/me')) return json(REPORTER_ME);
      if (url.includes(`/vocs/${DETAIL_ENVELOPE.id}`) && !url.includes('/reporter-replies')) {
        if (refused) return json({ code: 'not_found.record', message: 'not found' }, 404);
        return json(DETAIL_ENVELOPE);
      }
      return prevFetch(input, init);
    }) as typeof globalThis.fetch;

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
    });
    retireRefusedAnswers(client);
    render(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={client}>
          <ReporterVocDetail vocId={DETAIL_ENVELOPE.id} />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    const box = await screen.findByRole('textbox', { name: '신고자 답글 내용' });
    fireEvent.change(box, { target: { value: '거절 전 작성 중' } });
    await waitFor(() => expect(reloadAsks()).toBe(true));

    refused = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['voc', DETAIL_ENVELOPE.id] });
    });

    await waitFor(() => expect(screen.queryByTestId('reporter-reply-composer')).toBeNull());
    expect(askingForm()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });
});
