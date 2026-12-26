import type { FrontendPermissionState } from '../../../../../lib/api';
import { SURVEY_TYPE_LABELS } from '../../../../../lib/copy/enum-labels';
import { registerAnchorLinkHost } from '../../../../../test/anchor-link-host';
import { surveyTypeSchema } from '@ap/feature-shared';
import { fireEvent, render, screen } from '@testing-library/react';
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
