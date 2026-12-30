import type { FrontendPermissionState } from '../../../../../lib/api';
import { SURVEY_TYPE_LABELS } from '../../../../../lib/copy/enum-labels';
import { registerAnchorLinkHost } from '../../../../../test/anchor-link-host';
import { surveyTypeSchema } from '@ap/feature-shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../components/request-access-button', () => ({
  RequestAccessButton: ({
    capability,
    managedSystemId,
    returnRouteIntent,
  }: {
    capability: string;
    managedSystemId?: string;
    returnRouteIntent: string;
  }) => (
    <button
      type="button"
      data-managed-system-id={managedSystemId ?? ''}
      data-return-route-intent={returnRouteIntent}
      data-testid={`request-access-${capability}`}
    >
      권한 요청
    </button>
  ),
}));

import type { Survey } from '../../../types';
import { SurveyList } from '../SurveyList';

beforeAll(registerAnchorLinkHost);

const survey: Survey = {
  id: 'survey-1',
  display_id: 'SRV-21',
  title: 'Q3 사용성 진단',
  type: 'discovery',
  status: 'draft',
  description: '설문 설명',
  primary_managed_system_id: 'managed-system-1',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: 'actor-1',
  opened_at: null,
  closed_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-20T00:00:00.000Z',
  questions: [],
};

function renderEmptyList(props: {
  canCreate: boolean;
  permissionState?: FrontendPermissionState;
  requestManagedSystemId?: string;
}) {
  render(
    <SurveyList
      surveys={[]}
      isLoading={false}
      error={null}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
      canCreate={props.canCreate}
      {...(props.permissionState !== undefined ? { permissionState: props.permissionState } : {})}
      requestManagedSystemId={props.requestManagedSystemId}
    />,
  );
}

describe('SurveyList empty state', () => {
  it('renders the existing creation recovery when survey creation is allowed', () => {
    renderEmptyList({ canCreate: true });

    expect(screen.getByText('생성된 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('설문을 만들어 응답을 수집하세요.')).toBeInTheDocument();
    expect(screen.getByTestId('survey-empty-create-button')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('shows one primary 설문 생성 opener on an empty list — the empty state owns it (#1167 C-3)', () => {
    renderEmptyList({ canCreate: true });

    expect(screen.getByTestId('survey-empty-create-button')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-button')).not.toBeInTheDocument();
  });

  it('resets the status tab and search after a filtered miss', async () => {
    render(
      <SurveyList
        surveys={[survey]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole('tab', { name: /진행 중/ }));
    const search = screen.getByRole('textbox', { name: '설문 검색' });
    expect(search).toHaveAttribute('data-size', 'toolbar');
    await userEvent.type(search, '찾을 수 없음');

    expect(await screen.findByText('현재 조건에 맞는 설문이 없습니다')).toBeInTheDocument();
    expect(screen.getByText('상태: 진행 중 · 검색어: 찾을 수 없음')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '필터 초기화' }));

    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /전체/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('textbox', { name: '설문 검색' })).toHaveValue('');
  });

  it('moves focus to the search field when pressing 필터 초기화 from the empty filtered state (#4819)', async () => {
    render(
      <SurveyList
        surveys={[survey]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const search = screen.getByRole('textbox', { name: '설문 검색' });
    await userEvent.type(search, '찾을 수 없음');
    const resetButton = await screen.findByRole('button', { name: '필터 초기화' });
    resetButton.focus();
    await userEvent.keyboard('{Enter}');

    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
    expect(document.activeElement).toBe(search);
  });

  it('places the request and participation buttons in one action row', () => {
    renderEmptyList({
      canCreate: false,
      permissionState: 'request_access',
      requestManagedSystemId: 'managed-system-1',
    });

    expect(screen.getByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('참여할 설문은 설문 참여에서 확인하세요.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '설문 참여' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
    const request = screen.getByTestId('request-access-survey.manage');
    const participate = screen.getByRole('link', { name: '설문 참여' });
    expect(request).toHaveAttribute('data-managed-system-id', 'managed-system-1');
    expect(participate).toHaveClass('border');
    expect(participate.parentElement).toHaveClass('flex', 'flex-wrap');
    expect(participate.parentElement?.firstElementChild).toContainElement(request);
    expect(screen.queryByTestId('survey-empty-create-button')).not.toBeInTheDocument();
  });

  // #2649: survey.manage is granted per system, so a request without one is rejected by the server.
  it('asks for a system instead of offering a request that cannot name one', () => {
    renderEmptyList({ canCreate: false, permissionState: 'request_access' });

    expect(screen.getByTestId('survey-empty-select-system')).toHaveTextContent(
      '시스템을 선택한 뒤 설문 관리 권한을 요청하세요.',
    );
    expect(screen.queryByTestId('request-access-survey.manage')).not.toBeInTheDocument();
  });

  it('renders contact-admin recovery for a non-requestable missing survey.manage permission', () => {
    renderEmptyList({ canCreate: false, permissionState: 'blocked_non_requestable' });

    expect(screen.getByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('참여할 설문은 설문 참여에서 확인하세요.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '설문 참여' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
    expect(screen.getByTestId('survey-empty-contact-admin')).toHaveTextContent(
      '담당 관리자에게 문의하세요.',
    );
    expect(screen.queryByTestId('request-access-survey.manage')).not.toBeInTheDocument();
  });

  it('fails closed with contact-admin recovery when survey permission state is unavailable', () => {
    // Omit the optional prop to preserve the unavailable-state fail-closed path.
    renderEmptyList({ canCreate: false });

    expect(screen.getByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('참여할 설문은 설문 참여에서 확인하세요.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '설문 참여' })).toHaveAttribute(
      'href',
      '/surveys/participate',
    );
    expect(screen.getByTestId('survey-empty-contact-admin')).toHaveTextContent(
      '담당 관리자에게 문의하세요.',
    );
    expect(screen.queryByTestId('request-access-survey.manage')).not.toBeInTheDocument();
  });
});

describe('SurveyList tabs', () => {
  it('uses shared tabs with status counts and preserves filtering and row selection', () => {
    const onSelect = vi.fn();
    const openSurvey = {
      ...survey,
      id: 'survey-open',
      display_id: 'SRV-22',
      status: 'open' as const,
    };
    render(
      <SurveyList
        surveys={[survey, openSurvey]}
        isLoading={false}
        error={null}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByRole('tablist', { name: '설문 상태' })).toBeInTheDocument();
    const allTab = screen.getByRole('tab', { name: /^전체\s*,\s*2$/ });
    const panel = screen.getByRole('tabpanel');
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(allTab).toHaveAttribute('aria-controls', panel.id);
    expect(document.getElementById(allTab.getAttribute('aria-controls') ?? '')).toBe(panel);
    expect(panel).toHaveAttribute('aria-labelledby', allTab.id);
    expect(screen.getByRole('tab', { name: /^진행 중\s*,\s*1$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^초안\s*,\s*1$/ })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /^진행 중\s*,\s*1$/ }));

    const openTab = screen.getByRole('tab', { name: /^진행 중\s*,\s*1$/ });
    expect(openTab).toHaveAttribute('aria-selected', 'true');
    expect(openTab).toHaveAttribute('aria-controls', panel.id);
    expect(document.getElementById(openTab.getAttribute('aria-controls') ?? '')).toBe(panel);
    expect(panel).toHaveAttribute('aria-labelledby', openTab.id);
    expect(screen.queryByTestId('survey-row-survey-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('survey-row-survey-open'));
    expect(onSelect).toHaveBeenCalledWith('survey-open');
  });
});

describe('SurveyList type labels', () => {
  it.each(surveyTypeSchema.options)('renders a display label for survey type %s', (type) => {
    render(
      <SurveyList
        surveys={[{ ...survey, type }]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        canCreate
      />,
    );

    expect(screen.getByText(SURVEY_TYPE_LABELS[type])).toBeInTheDocument();
    expect(screen.queryByText(type, { exact: true })).not.toBeInTheDocument();
  });
});

describe('SurveyList table', () => {
  it.each(['title', 'operator'] as const)('exposes the full long %s on its clipped text', (field) => {
    const title = '여러 화면에서 반복하는 업무의 불편과 개선 우선순위를 확인하기 위한 예시 설문 제목';
    const operator = '서비스 이용 흐름 개선을 담당하는 예시 운영 담당자 이름';
    const value = field === 'title' ? title : operator;
    render(<SurveyList
      surveys={[{ ...survey, title, operator_actor_id: 'actor-2' }]}
      isLoading={false}
      error={null}
      onSelect={vi.fn()}
      actorNamesById={new Map([['actor-2', operator]])}
    />);

    const row = screen.getByRole('row', { name: new RegExp(value) });
    expect(within(row).getByText(value)).toHaveAttribute('title', value);
  });

  it('reads column names with the values and reads number, type and system in order', () => {
    render(<SurveyList
      surveys={[{ ...survey, operator_actor_id: 'actor-2' }]}
      isLoading={false}
      error={null}
      onSelect={vi.fn()}
      managedSystemNamesById={new Map([['managed-system-1', '예시 시스템']])}
      actorNamesById={new Map([['actor-2', '예시 담당자']])}
    />);

    const table = within(screen.getByRole('table', { name: '설문 목록' }));
    expect(table.getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual([
      '제목', '상태', '설문 정보', '담당자',
    ]);
    expect(table.getByRole('row', {
      name: '제목 Q3 사용성 진단 상태 초안 담당자 예시 담당자 설문 정보 SRV-21 탐색 예시 시스템',
    })).toBeInTheDocument();
    const owner = table.getByRole('cell', { name: '예시 담당자' });
    expect(owner.childElementCount).toBe(1);
    expect(owner.firstElementChild?.childElementCount).toBe(0);
    const facts = table.getByRole('cell', { name: 'SRV-21 탐색 예시 시스템' });
    expect(within(facts).getByText('예시 시스템')).not.toHaveClass('border');
  });

  it.each([
    ['draft', '초안', 'border-status-internal-todo'],
    ['open', '진행 중', 'bg-status-internal-doing'],
    ['closed', '종료됨', 'bg-accent-neutral'],
  ] as const)('shows %s as a word with the agreed mark', (status, label, mark) => {
    render(<SurveyList surveys={[{ ...survey, status }]} isLoading={false} error={null} onSelect={vi.fn()} />);

    const badge = screen.getByRole('cell', { name: label });
    const word = within(badge).getByText(label);
    const dot = word.querySelector('[aria-hidden="true"]');
    expect(dot).toHaveClass(mark);
    if (status === 'draft') expect(dot).toHaveClass('border');
    else expect(dot).not.toHaveClass('border');
    expect(word).not.toHaveClass('font-semibold');
    expect(word).not.toHaveClass('font-bold');
  });

  it.each(['click', 'Enter', 'Space'] as const)('opens the focused row with %s and keeps its selection and focus', async (press) => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const props = { surveys: [survey], isLoading: false, error: null, onSelect };
    const { rerender } = render(<SurveyList {...props} />);
    const row = screen.getByRole('row', { name: /Q3 사용성 진단/, selected: false });
    const opener = within(row).getByRole('button', { name: (name) => name.startsWith(`제목 ${survey.title} `) });
    opener.focus();

    if (press === 'click') await user.click(within(row).getByText(survey.title));
    else await user.keyboard(press === 'Enter' ? '{Enter}' : ' ');

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(survey.id);
    rerender(<SurveyList {...props} selectedId={survey.id} />);
    expect(screen.getByRole('row', { name: /Q3 사용성 진단/, selected: true })).toBe(row);
    expect(opener).toHaveFocus();
  });

  it('announces loading rows before counts are available and offers retry after an error', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const props = { surveys: [], onSelect: vi.fn(), onRetry };
    const { rerender } = render(<SurveyList {...props} isLoading error={null} />);
    const loading = screen.getByRole('rowgroup', { name: '설문 목록을 불러오는 중' });
    expect(within(loading).getAllByRole('row', { busy: true })).toHaveLength(2);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();

    rerender(<SurveyList {...props} isLoading={false} error={new Error('list read failed')} />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('설문 목록을 불러오지 못했습니다')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: '다시 시도' });
    retry.focus();
    await user.keyboard('{Enter}');
    expect(onRetry).toHaveBeenCalledOnce();
    expect(retry).toHaveFocus();
  });
});
