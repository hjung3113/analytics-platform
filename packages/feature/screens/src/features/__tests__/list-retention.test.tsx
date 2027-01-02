// #5016 slice 5 — table-driven list retention test across the migrated list screens.
// Uses the production QueryClient (`createFeatureQueryClient`) so 403/404 withdrawal and
// 503/offline retention behave exactly as in the app.

import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HostSeam, HostSeamProvider } from '../../lib/host/host-seam';
import type { HostSearch } from '../../lib/host/search';
import { GLOSSARY } from '../../lib/copy/glossary';
import { VOC_TRIAGE_PAGING_COPY, VOC_TRIAGE_TAB_EMPTY_LABEL } from '../../lib/copy/voc-views';
import { SURVEY_PARTICIPATION_COPY } from '../../lib/copy/survey-participation';
import { createFeatureQueryClient } from '../../lib/query/query-client';
import { PERMISSION_REQUESTS_PAGE_COPY } from '../../lib/copy/permission-requests';
import { PermissionGroupsScreen } from '../admin/permissions/permission-groups-screen';
import { AnswerableSurveysSection } from '../home/AnswerableSurveysSection';
import { InboxPanel } from '../home/InboxPanel';
import { PermissionGroupCatalog } from '../home/permission-requests/PermissionGroupCatalog';
import { SurveyParticipationScreen } from '../surveys/components/participation/SurveyParticipationScreens';
import { ManagedSystemsAdminPage } from '../admin/managed-systems/ManagedSystemsScreen';
import { PermissionRequestsScreen } from '../home/permission-requests/PermissionRequestsScreen';
import { LinksScreen } from '../integration/routes/LinksScreen';
import { SurveyListScreen } from '../surveys/components/list/SurveyListScreen';
import { FindingsScreen } from '../findings/routes/FindingsScreen';
import { EvidenceScreen } from '../integration/routes/EvidenceScreen';
import { MilestonesScreen } from '../tasks/routes/MilestonesScreen';
import { TaskBoardScreen } from '../tasks/routes/TaskBoardScreen';
import { TaskListScreen } from '../tasks/routes/TaskListScreen';
import { TaskRequestsScreen } from '../tasks/routes/TaskRequestsScreen';
import { VocClusterListShell } from '../voc-cluster/components/detail/VocClusterListShell';
import { PublicVocListScreen } from '../voc/components/public/PublicVocListScreen';
import { TriageScreen } from '../voc/components/triage/TriageScreen';
import { InboxScreen } from '../voc/routes/InboxScreen';

const WORKSPACE_ID = '90000000-0000-4000-8000-000000000009';
const ACTOR_ID = '60000000-0000-4000-8000-000000000006';
const MS_ID = '30000000-0000-4000-8000-000000000003';
const ROW_1 = '10000000-0000-4000-8000-000000000001';
const SOURCE_ID = '40000000-0000-4000-8000-000000000004';
const NOW = '2026-10-01T00:00:00.000Z';

const FINDING_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'FND-5016',
  primary_managed_system_id: MS_ID,
  title: '보존할 Finding 제목',
  summary: '요약',
  source_type: 'voc_cluster',
  source_id: SOURCE_ID,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 1,
  severity: 'high',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: null,
  linked_milestone_id: null,
  created_by: ACTOR_ID,
  created_at: NOW,
  updated_at: NOW,
  source: null,
};

const MILESTONE_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'MLS-5016',
  primary_managed_system_id: MS_ID,
  analytics_area_id: null,
  owner_actor_id: ACTOR_ID,
  title: '보존할 Milestone 제목',
  why: '이유',
  status: 'in_progress',
  start_date: '2026-10-01',
  target_date: '2026-12-01',
  created_by: ACTOR_ID,
  progress: { total: 1, released_done: 0, in_flight: 1, queued: 0, percent: 0 },
  created_at: NOW,
  updated_at: NOW,
};

const TASK_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'TASK-5016',
  title: '보존할 Task 제목',
  primary_managed_system_id: MS_ID,
  status: 'todo',
  priority: 'medium',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  analytics_area_id: null,
  milestone_id: null,
  source_task_request_id: null,
  created_by: ACTOR_ID,
  created_at: NOW,
  updated_at: NOW,
};

const REQUEST_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'REQ-5016',
  source_type: 'finding',
  source_id: SOURCE_ID,
  primary_managed_system_id: MS_ID,
  evidence_summary: '요약',
  requested_outcome: '보존할 Task 요청 제목',
  requester_actor_id: ACTOR_ID,
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: NOW,
  updated_at: NOW,
  source: undefined,
};

const EVIDENCE_1 = {
  id: ROW_1,
  finding_id: SOURCE_ID,
  primary_managed_system_id: MS_ID,
  analytics_area_id: null,
  sentiment: null,
  importance: null,
  source_type: 'voc',
  content_state: 'available',
  quote_or_summary: '보존할 Evidence 발췌',
  created_at: NOW,
  finding: {
    id: SOURCE_ID,
    display_id: 'FND-5016',
    title: '보존할 Finding 제목',
  },
  source: {
    id: SOURCE_ID,
    display_id: 'VOC-5016',
    title: '보존할 VOC 제목',
    route: `/vocs/${SOURCE_ID}`,
  },
};

const CLUSTER_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'CLU-5016',
  primary_managed_system_id: MS_ID,
  title: '보존할 Cluster 제목',
  summary: null,
  status: 'draft',
  created_by: ACTOR_ID,
  member_count: 2,
  linked_findings: [],
  created_at: NOW,
  updated_at: NOW,
};

const VOC_1 = {
  id: ROW_1,
  workspace_id: WORKSPACE_ID,
  display_id: 'VOC-5016',
  title: '보존할 VOC 제목',
  primary_managed_system_id: MS_ID,
  analytics_area_id: null,
  reporter_facing_status: 'received',
  internal_status: 'new',
  severity: 'medium',
  owner_actor_id: null,
  owner_team_id: null,
  created_by: ACTOR_ID,
  created_at: NOW,
  updated_at: NOW,
  managed_system: { id: MS_ID, name: 'Billing Ops' },
};

const PUBLIC_VOC_1 = {
  id: ROW_1,
  display_id: 'VOC-5016',
  title: '보존할 공개 VOC 제목',
  managed_system: { id: MS_ID, name: 'Billing Ops' },
  reporter_facing_status: 'received',
  mine: false,
  created_at: NOW,
  updated_at: NOW,
};

const SURVEY_1 = {
  id: ROW_1, display_id: 'SUR-5016', type: 'discovery', status: 'open', title: '보존할 설문 제목', description: null,
  primary_managed_system_id: MS_ID, analytics_area_id: null, operator_actor_id: null, responses_identity_protected: true,
  created_by: ACTOR_ID, opened_at: NOW, closed_at: null, created_at: NOW, updated_at: NOW,
};

const LINK_1 = {
  id: ROW_1, source_type: 'voc', source_id: SOURCE_ID, target_type: 'voc', target_id: ROW_1, relation_type: 'related_to',
  visibility: 'internal_only', status: 'active', managed_system_id: MS_ID, created_by: ACTOR_ID, created_at: NOW, updated_at: NOW,
  visibility_state: 'allowed',
};

const SYSTEM_1 = {
  id: MS_ID, workspace_id: WORKSPACE_ID, name: '보존할 시스템', slug: 'kept', description: null, archived_at: null,
  default_owner_actor_id: null, default_owner_team_id: null, default_reviewer_actor_id: null, default_reviewer_team_id: null,
  created_at: NOW, updated_at: NOW,
};

const PERMISSION_REQUEST_1 = {
  id: ROW_1, requester_actor_id: ACTOR_ID, requested_capability: 'voc.read', requested_managed_system_id: null, requested_object_type: null,
  requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null, requested_expiration: null, permission_group: null, batch_id: null, reason: '보존할 권한 요청 사유',
  status: 'pending', revision: 1, return_route_intent: null, created_at: NOW, updated_at: NOW,
};

const GROUP_1 = {
  id: ROW_1, name: '보존할 권한 그룹', description: '설명', kind: 'operator', owner: { actor_id: ACTOR_ID, display_name: '작성자' },
  capabilities: ['workspace.read'], shared_with: [], grant_count: 2, can_edit: true, updated_at: NOW,
};

const ANSWERABLE_1 = { survey_id: ROW_1, display_id: 'SUR-5016', title: '보존할 응답 설문', type: 'discovery', question_count: 1, opened_at: NOW };

const NOTIFICATION_1 = {
  id: ROW_1, event_type: 'voc.assigned_to_me', subject_type: 'voc', subject_id: ROW_1, summary: '보존할 알림 요약', detail: { voc_id: SOURCE_ID },
  created_at: NOW, read_at: null, archived_at: null,
};

const AREA_1 = {
  id: SOURCE_ID, workspace_id: WORKSPACE_ID, managed_system_id: MS_ID, name: '보존할 분석 영역', slug: 'kept-area', description: null,
  owner_actor_id: null, owner_team_id: null, default_owner_actor_id: null, default_owner_team_id: null, archived_at: null, created_at: NOW, updated_at: NOW,
};

const REREAD_NOTICE_TEXT = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function forbidden() {
  return json({ code: 'permission.denied', message: 'denied' }, 403);
}

function unavailable() {
  return json({ code: 'internal.unavailable', message: 'unavailable' }, 503);
}

function makeHostSeam(initial: HostSearch = {}): HostSeam {
  let search = initial;
  const navigate = (to: string) => {
    search = Object.fromEntries(new URL(to, 'http://localhost').searchParams);
    for (const changed of readers) changed();
  };
  const readers = new Set<() => void>();
  const subscribe = (changed: () => void) => {
    readers.add(changed);
    return () => { readers.delete(changed); };
  };
  return {
    canLink: () => true,
    Link: ({ to, children, className }) => <a href={to} className={className}>{children}</a>,
    notifyError: () => {},
    notifySuccess: () => {},
    notify: () => 'notice',
    dismiss: () => {},
    useHere: () => '/',
    useSearch: () => React.useSyncExternalStore(subscribe, () => search),
    useNavigate: () => navigate,
    useTitle: () => {},
    lang: 'ko',
  };
}

type FailureMode = 'ok' | 'empty' | '503' | 'offline' | '403' | 'role' | 'more' | 'more-503';
type Rule = (query: URLSearchParams) => FailureMode;

interface ScreenCase {
  name: string;
  listPath: string;
  queryKeyPrefix: readonly unknown[];
  rowText: string | RegExp;
  /** `null`: the list has no words for an empty answer and leaves its place blank. */
  emptyText: string | RegExp | null;
  errorText: string | RegExp;
  hasPaging: boolean;
  isTaskBoard?: boolean;
  /** The list's own region, where the record open beside it repeats a row's title. */
  listRegion?: string;
  moreText?: string;
  /** The page scrolls, not the list: the notice stands in the flow above the rows. */
  pageScrolls?: boolean;
  /** Further paths whose answer the list shows, such as its tab counts. */
  alsoReads?: string[];
  /** Names a concrete Managed System, so that an empty answer needs the permission check. */
  scoped?: boolean;
  makeBody: (mode: 'ok' | 'empty' | 'more') => unknown;
  render: (seam: HostSeam) => React.ReactElement;
}

const SCREENS: ScreenCase[] = [
  {
    name: 'FindingsScreen',
    scoped: true,
    listPath: '/findings',
    queryKeyPrefix: ['findings'],
    rowText: '보존할 Finding 제목',
    emptyText: /생성된 Finding이 없습니다/,
    errorText: /Finding 목록을 불러오지 못했습니다/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { total: 0, has_more: false } }
        : {
            items: [FINDING_1],
            page: {
              total: mode === 'more' ? 2 : 1,
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <FindingsScreen renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'MilestonesScreen',
    scoped: true,
    listPath: '/milestones',
    queryKeyPrefix: ['milestones', 'list'],
    rowText: '보존할 Milestone 제목',
    emptyText: /표시할 마일스톤이 없습니다/,
    errorText: /마일스톤 목록을 불러오지 못했습니다/,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [MILESTONE_1] }),
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <MilestonesScreen renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'TaskListScreen',
    scoped: true,
    listPath: '/tasks',
    queryKeyPrefix: ['tasks'],
    rowText: '보존할 Task 제목',
    emptyText: /Task가 없습니다/,
    errorText: /Task 목록을 불러오지 못했습니다/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { total: 0, has_more: false } }
        : {
            items: [TASK_1],
            page: {
              total: mode === 'more' ? 2 : 1,
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <TaskListScreen view="backlog" autoSelect={false} renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'TaskBoardScreen',
    scoped: true,
    listPath: '/tasks',
    queryKeyPrefix: ['tasks', 'board'],
    rowText: '보존할 Task 제목',
    emptyText: /^Task는 Task 요청에서 전환됩니다/, // also in the head: the body's own stands in its `status`
    errorText: /Task 보드를 불러오지 못했습니다/,
    hasPaging: true,
    isTaskBoard: true,
    alsoReads: ['/milestones'],
    makeBody: (mode) => ({
      items: mode === 'empty' ? [] : [TASK_1],
      page: { total: mode === 'empty' ? 0 : mode === 'more' ? 2 : 1, has_more: mode === 'more', ...(mode === 'more' ? { cursor: 'c1' } : {}) },
    }),
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <TaskBoardScreen renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'TaskRequestsScreen',
    listPath: '/task-requests',
    queryKeyPrefix: ['task-requests'],
    rowText: '보존할 Task 요청 제목',
    emptyText: /Task 요청이 없습니다/,
    errorText: /Task 요청 목록을 불러오지 못했습니다/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { total: 0, has_more: false } }
        : {
            items: [REQUEST_1],
            page: {
              total: mode === 'more' ? 2 : 1,
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <TaskRequestsScreen autoSelect={false} renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'EvidenceScreen',
    scoped: true,
    listPath: '/evidence-highlights',
    queryKeyPrefix: ['evidence-inventory'],
    rowText: '보존할 Evidence 발췌',
    emptyText: /근거가 없습니다|등록된 근거가 없습니다/,
    errorText: /근거를 불러오지 못했습니다|근거 목록을 불러오지 못했습니다/,
    hasPaging: true,
    moreText: '더 보기',
    makeBody: (mode) => ({
      items: mode === 'empty' ? [] : [EVIDENCE_1],
      page: { has_more: mode === 'more', ...(mode === 'more' ? { cursor: 'c1' } : {}) },
    }),
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <EvidenceScreen renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'VocClusterListShell',
    listPath: '/voc-clusters',
    alsoReads: ['/voc-cluster-suggestions'],
    queryKeyPrefix: ['voc-clusters'],
    rowText: '보존할 Cluster 제목',
    emptyText: /생성된 반복 VOC가 없습니다/,
    errorText: /반복 VOC 목록을 불러오지 못했습니다/,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [CLUSTER_1] }),
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <VocClusterListShell
          selectedId={null}
          onSelect={() => {}}
          onCloseDetail={() => {}}
          renderDetail={() => null}
        />
      </HostSeamProvider>
    ),
  },
  {
    name: 'InboxScreen',
    listPath: '/vocs',
    alsoReads: ['/analytics-areas', '/managed-systems', '/me/permissions/scope'],
    queryKeyPrefix: ['vocs'],
    rowText: '보존할 VOC 제목',
    emptyText: /큐가 비었습니다/,
    errorText: /불러오기 실패/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { total: 0, has_more: false } }
        : {
            items: [VOC_1],
            page: {
              total: mode === 'more' ? 2 : 1,
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <InboxScreen view="inbox" renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'TriageScreen',
    listRegion: GLOSSARY.triageQueue,
    moreText: VOC_TRIAGE_PAGING_COPY.more,
    listPath: '/vocs',
    alsoReads: ['/nav/counts', '/analytics-areas', '/managed-systems', '/me/permissions/scope'],
    queryKeyPrefix: ['vocs'],
    rowText: '보존할 VOC 제목',
    emptyText: VOC_TRIAGE_TAB_EMPTY_LABEL,
    errorText: /불러오기 실패/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { total: 0, has_more: false } }
        : {
            items: [{ ...VOC_1, triage_state: 'untriaged', similar_count: 0, attachment_count: 0, review_postponed_at: null }],
            page: {
              total: mode === 'more' ? 2 : 1,
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <TriageScreen />
      </HostSeamProvider>
    ),
  },
  {
    name: 'PublicVocListScreen',
    listPath: '/vocs/public',
    queryKeyPrefix: ['vocs', 'public'],
    rowText: '보존할 공개 VOC 제목',
    emptyText: /볼 수 있는 VOC가 없습니다/,
    errorText: /불러오기 실패/,
    hasPaging: true,
    makeBody: (mode) =>
      mode === 'empty'
        ? { items: [], page: { has_more: false } }
        : {
            items: [PUBLIC_VOC_1],
            page: {
              has_more: mode === 'more',
              ...(mode === 'more' ? { cursor: 'c1' } : {}),
            },
          },
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <PublicVocListScreen
          query={{ q: '', mine: false, systemId: null }}
          onQueryChange={() => {}}
          selectedId={null}
          onSelect={() => {}}
        />
      </HostSeamProvider>
    ),
  },
  {
    name: 'SurveyListScreen',
    listPath: '/surveys',
    queryKeyPrefix: ['surveys'],
    rowText: '보존할 설문 제목',
    emptyText: /생성된 설문이 없습니다|관리할 수 있는 설문이 없습니다|설문이 없습니다/,
    errorText: '설문 목록을 불러오지 못했습니다',
    hasPaging: false,
    makeBody: (mode) => (mode === 'empty' ? [] : [SURVEY_1]),
    render: (seam) => (
      <HostSeamProvider value={seam}>
        <SurveyListScreen context={{}} selectedId={null} onSelect={() => {}} onClose={() => {}} onRemoveFilters={() => {}}
          onCreated={() => {}} managedSystemNamesById={undefined} actorNamesById={undefined} renderDetail={() => null} />
      </HostSeamProvider>
    ),
  },
  {
    name: 'LinksScreen',
    listPath: '/entity-links',
    queryKeyPrefix: ['entity-links'],
    rowText: /VOC.*40000000|40000000/,
    emptyText: '연결 관계가 없습니다.',
    errorText: '연결 관계 목록을 불러오지 못했습니다',
    hasPaging: true,
    moreText: '더 보기',
    makeBody: (mode) => ({
      items: mode === 'empty' ? [] : [LINK_1],
      page: { has_more: mode === 'more', ...(mode === 'more' ? { cursor: 'c1' } : {}) },
    }),
    render: (seam) => <HostSeamProvider value={seam}><LinksScreen /></HostSeamProvider>,
  },
  {
    name: 'ManagedSystemsScreen',
    listPath: '/managed-systems',
    pageScrolls: true,
    queryKeyPrefix: ['managed-systems'],
    rowText: '보존할 시스템',
    emptyText: '등록된 시스템이 없습니다.',
    errorText: /^오류:/,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [SYSTEM_1], total: mode === 'empty' ? 0 : 1 }),
    render: (seam) => <HostSeamProvider value={seam}><ManagedSystemsAdminPage /></HostSeamProvider>,
  },
  {
    name: 'PermissionRequestsScreen',
    pageScrolls: true,
    listPath: '/permission-requests/mine',
    queryKeyPrefix: ['permission-requests-mine'],
    rowText: '보존할 권한 요청 사유',
    emptyText: PERMISSION_REQUESTS_PAGE_COPY.empty,
    errorText: '요청을 불러오지 못했습니다.',
    hasPaging: false,
    makeBody: (mode) => ({ requests: mode === 'empty' ? [] : [PERMISSION_REQUEST_1] }),
    render: (seam) => <HostSeamProvider value={seam}><PermissionRequestsScreen tabs={{ active: 'history', onChange: () => {} }} /></HostSeamProvider>,
  },
  {
    name: 'PermissionGroupsScreen',
    listPath: '/permission-groups',
    queryKeyPrefix: ['permission-groups'],
    rowText: '보존할 권한 그룹',
    emptyText: '표시할 권한 그룹이 없습니다.',
    errorText: /^권한 그룹을 불러오지 못했습니다/,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [GROUP_1] }),
    render: (seam) => <HostSeamProvider value={seam}><PermissionGroupsScreen /></HostSeamProvider>,
  },
  {
    name: 'PermissionGroupCatalog',
    pageScrolls: true,
    listPath: '/permission-groups',
    queryKeyPrefix: ['permission-groups'],
    rowText: /^보존할 권한 그룹/,
    emptyText: null,
    errorText: /^권한 그룹을 불러오지 못했습니다/,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [GROUP_1] }),
    render: (seam) => <HostSeamProvider value={seam}><PermissionGroupCatalog selected={null} requestable={[]} onPick={() => {}} disabled={false} /></HostSeamProvider>,
  },
  {
    name: 'AnswerableSurveysSection',
    pageScrolls: true,
    listPath: '/me/answerable-surveys',
    queryKeyPrefix: ['surveys'],
    rowText: '보존할 응답 설문',
    emptyText: SURVEY_PARTICIPATION_COPY.noAnswerableSurveys,
    errorText: SURVEY_PARTICIPATION_COPY.answerableLoadError,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [ANSWERABLE_1], page: { has_more: false } }),
    render: (seam) => <HostSeamProvider value={seam}><AnswerableSurveysSection /></HostSeamProvider>,
  },
  {
    name: 'SurveyParticipationScreen',
    pageScrolls: true,
    listPath: '/me/answerable-surveys',
    alsoReads: ['/me/survey-responses'],
    queryKeyPrefix: ['surveys'],
    rowText: '보존할 응답 설문',
    emptyText: SURVEY_PARTICIPATION_COPY.noAnswerableSurveys,
    errorText: SURVEY_PARTICIPATION_COPY.answerableLoadError,
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [ANSWERABLE_1], page: { has_more: false } }),
    render: (seam) => <HostSeamProvider value={seam}><SurveyParticipationScreen variant="embedded" /></HostSeamProvider>,
  },
  {
    name: 'InboxPanel',
    pageScrolls: true,
    listPath: '/notifications',
    queryKeyPrefix: ['notifications'],
    rowText: /보존할 알림 요약/,
    emptyText: '읽지 않은 알림이 없습니다.',
    errorText: '알림을 불러오지 못했습니다.',
    hasPaging: false,
    makeBody: (mode) => ({ items: mode === 'empty' ? [] : [NOTIFICATION_1], unread_count: mode === 'empty' ? 0 : 1, page: { has_more: false } }),
    render: (seam) => <HostSeamProvider value={seam}><InboxPanel /></HostSeamProvider>,
  },
];

function installServer(spec: ScreenCase) {
  let rule: Rule = () => 'ok';
  let allowed = true;
  const asked: URLSearchParams[] = [];
  /** Every request, path and all. */
  const requests: string[] = [];
  let failing: string | null = null;
  let held: Promise<void> | null = null;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    const request = url.pathname + url.search;
    requests.push(request);
    if (request === failing) return unavailable();
    if (held !== null && url.pathname === spec.listPath) await held;
    if (url.pathname === '/me') {
      return json({
        actor: {
          id: ACTOR_ID,
          external_id: 'admin',
          email: 'admin@platform.local',
          display_name: 'Admin',
          role_level: 'admin',
        },
        workspace_id: WORKSPACE_ID,
      });
    }
    if (url.pathname === '/me/permissions/check') {
      return json(allowed
        ? { state: 'approved', decision: { allow: true, via: 'role', requestable: null } }
        : { state: 'request_access', decision: { allow: false, reason: 'missing_grant', requestable: ['x'] } });
    }
    if (url.pathname === '/milestones' && spec.listPath !== url.pathname) return json({ items: [MILESTONE_1] });
    if (url.pathname === '/me/permissions/scope') return json({ scope: { kind: 'all' } });
    if (url.pathname === '/managed-systems' && spec.listPath !== '/managed-systems') {
      return json({ items: [{ id: MS_ID, name: 'Billing Ops', archived_at: null }], page: { has_more: false } });
    }
    if (url.pathname.endsWith('/default-diagnostics')) return json({ items: [] });
    if (url.pathname === '/analytics-areas') {
      return json({ items: [], page: { has_more: false } });
    }
    if (url.pathname === '/actors') return json({ actors: [] });
    if (url.pathname === '/actors/resolve') return json({ actors: [], teams: [] });
    if (url.pathname === '/voc-cluster-suggestions') return json({ available: true, items: [] });
    if (url.pathname === '/nav/counts') return json({ counts: { 'voc.triage': 1 } });
    if (url.pathname === '/me/survey-responses') return json({ items: [], page: { has_more: false } });
    if (url.pathname === '/permission-requests/mine' && spec.listPath !== url.pathname) return json({ requests: [] });

    if (url.pathname === spec.listPath) {
      asked.push(url.searchParams);
      const mode = rule(url.searchParams);
      // Only the column of the one Task has rows, and only it has a further page.
      const status = url.searchParams.get('status');
      if (spec.isTaskBoard && status && status !== 'todo' && ['ok', 'more', 'more-503'].includes(mode)) return json(spec.makeBody('empty'));
      if (mode === 'more') return json(spec.makeBody('more'));
      if (mode === 'more-503') {
        return url.searchParams.has('cursor') ? unavailable() : json(spec.makeBody('more'));
      }
      if (mode === 'role') return json({ code: 'permission.denied', message: 'denied', detail: { reason: 'role_required' } }, 403);
      if (mode === '503') return unavailable();
      if (mode === 'offline') throw new TypeError('Failed to fetch');
      if (mode === '403') return forbidden();
      if (mode === 'empty') return json(spec.makeBody('empty'));
      return json(spec.makeBody('ok'));
    }
    return json({ items: [], page: { total: 0, has_more: false } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    asked,
    requests,
    /** One request fails, the others answer. */
    fail(request: string | null) { failing = request; },
    /** The list's requests wait until the returned function is called. */
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => { release = () => { held = null; resolve(); }; });
      return release;
    },
    setMode(next: FailureMode) { rule = () => next; },
    /** Answers each request by its parameters. */
    setRule(next: Rule) { rule = next; },
    deny() { allowed = false; },
  };
}

function renderScreen(spec: ScreenCase, search: HostSearch = {}) {
  const client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retry: false, retryDelay: 0 } });
  const seam = makeHostSeam(search);
  const view = render(
    <QueryClientProvider client={client}>
      {spec.render(seam)}
    </QueryClientProvider>,
  );
  return { client, ...view };
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

/** The list's own region where the record beside it repeats a row, else the page. */
function region(spec: ScreenCase) {
  const named = spec.listRegion === undefined ? null : screen.queryByRole('region', { name: spec.listRegion });
  return named === null ? screen : within(named);
}
const queryRow = (spec: ScreenCase): HTMLElement | null => region(spec).queryAllByText(spec.rowText)[0] ?? null;
async function findRow(spec: ScreenCase): Promise<HTMLElement> {
  await waitFor(() => expect(queryRow(spec)).not.toBeNull());
  return queryRow(spec) as HTMLElement;
}
/** The empty state in the body. The board's sentence also stands in its head. */
const queryEmpty = ({ emptyText, ...spec }: ScreenCase): HTMLElement | null => emptyText === null ? null
  : (spec.isTaskBoard ? screen.queryAllByRole('status') : [document.body])
    .flatMap((place) => within(place).queryAllByText(emptyText))[0] ?? null;
const notices = () => screen.queryAllByText(REREAD_NOTICE_TEXT);
const scroller = (element: HTMLElement | null) => element?.closest('.overflow-y-auto') ?? null;
/** The box that scrolls the whole list, which a board's columns stand inside. */
function outerScroller(row: HTMLElement): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (let box = row.parentElement; box !== null; box = box.parentElement) if (/overflow(-y)?-auto/.test(box.className)) found = box;
  return found;
}

async function reread(client: ReturnType<typeof createFeatureQueryClient>, spec: ScreenCase) {
  await act(() => client.invalidateQueries({ queryKey: spec.queryKeyPrefix }));
}

describe.each(SCREENS)('$name keeps what it was told (#5016)', (spec) => {
  it('rows, then 503: one notice outside the rows\' scroll area, the same row, and a retry that brings the list back', async () => {
    const server = installServer(spec);
    const { client } = renderScreen(spec);
    const row = await findRow(spec);

    server.setMode('503');
    await reread(client, spec);
    await waitFor(() => expect(notices()).toHaveLength(1));
    const [notice] = notices();
    expect(queryRow(spec)).toBe(row);
    expect(screen.queryByText(spec.errorText)).not.toBeInTheDocument();
    expect(screen.queryByText('이 열을 불러오지 못했습니다.')).not.toBeInTheDocument();
    if (spec.pageScrolls) expect(notice?.closest('.sticky') ?? null).toBeNull();
    else expect(scroller(row)?.contains(notice as HTMLElement)).not.toBe(true);

    server.setMode('ok');
    server.asked.length = 0;
    await userEvent.click(within(notice?.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(notices()).toHaveLength(0));
    expect(server.asked.length).toBeGreaterThan(0);
    expect(queryRow(spec)).toBe(row);
    expect(document.body).not.toHaveFocus();
  });

  it('rows, then a dropped connection or a paused client: the rows stay', async () => {
    const server = installServer(spec);
    const { client } = renderScreen(spec);
    const row = await findRow(spec);

    server.setMode('offline');
    await reread(client, spec);
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(queryRow(spec)).toBe(row);

    onlineManager.setOnline(false);
    act(() => { void client.invalidateQueries({ queryKey: spec.queryKeyPrefix }); });
    expect(queryRow(spec)).toBe(row);
    expect(screen.queryByText(spec.errorText)).not.toBeInTheDocument();
  });

  it('empty, then 503: still empty in its own words, with the notice', async () => {
    const server = installServer(spec);
    server.setMode('empty');
    const { client } = renderScreen(spec);
    const settled = () => spec.emptyText === null
      ? expect(screen.queryByText(/불러오는 중/)).toBeNull()
      : expect(queryEmpty(spec)).not.toBeNull();
    await waitFor(() => { expect(server.asked.length).toBeGreaterThan(0); settled(); });

    server.setMode('503');
    await reread(client, spec);

    await waitFor(() => expect(notices()).toHaveLength(1));
    settled();
    expect(screen.queryByText(spec.errorText)).not.toBeInTheDocument();
  });

  it('nothing, then 503: the reason with a retry, never empty', async () => {
    const server = installServer(spec);
    server.setMode('503');
    renderScreen(spec);

    const reason = await screen.findByText(spec.errorText);
    expect(queryEmpty(spec)).toBeNull();
    expect(notices()).toHaveLength(0);
    server.setMode('ok');
    const retry = screen.getAllByRole('button', { name: /^다시 (시도|불러오기|확인)$/ });
    expect(retry).toHaveLength(1);
    await userEvent.click(retry[0] as HTMLElement);
    await findRow(spec);
    expect(reason).not.toBeInTheDocument();
    expect(document.body, 'the focus of the retry went nowhere').not.toHaveFocus();
  });

  it('rows or a failure, then 403, then 503 or a paused client: gone for good', async () => {
    const server = installServer(spec);
    const { client } = renderScreen(spec);
    await findRow(spec);

    server.setMode('503');
    await reread(client, spec);
    await waitFor(() => expect(notices()).toHaveLength(1));
    server.setMode('403');
    await reread(client, spec);
    await waitFor(() => expect(queryRow(spec)).toBeNull());
    expect(notices()).toHaveLength(0);
    expect(queryEmpty(spec)).toBeNull();

    server.setMode('503');
    const asked = server.asked.length;
    await reread(client, spec);
    expect(server.asked.length, 'the list was asked again after the refusal').toBeGreaterThan(asked);
    expect(queryRow(spec)).toBeNull();
    expect(notices()).toHaveLength(0);
    onlineManager.setOnline(false);
    act(() => { void client.invalidateQueries({ queryKey: spec.queryKeyPrefix }); });
    expect(queryRow(spec)).toBeNull();
    expect(queryEmpty(spec)).toBeNull();
  });

  if (spec.scoped) {
    it('an empty scope the reader may not see stays refused when the list fails', async () => {
      const server = installServer(spec);
      server.setMode('empty');
      server.deny();
      const { client } = renderScreen(spec, { managedSystem: MS_ID });
      const card = await screen.findByRole('button', { name: /권한 요청/ });

      server.setMode('503');
      await reread(client, spec);
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.getByRole('button', { name: /권한 요청/ })).toBe(card);
      expect(queryEmpty(spec)).toBeNull();
      expect(notices()).toHaveLength(0);
    });
  }

  it('the notice stands under every toolbar and tab, above the rows and outside their scroll box', async () => {
    const server = installServer(spec);
    const { client } = renderScreen(spec);
    const row = await findRow(spec);
    server.setMode('503');
    await reread(client, spec);
    await waitFor(() => expect(notices()).toHaveLength(1));
    const notice = notices()[0] as HTMLElement;
    if (!spec.pageScrolls) {
      const frame = outerScroller(row);
      expect(frame !== null, 'the rows have a scroll box').toBe(true);
      expect(frame?.contains(notice), 'inside the scroll box of the rows').toBe(false);
    }
    const follows = (first: Element, second: Element) =>
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(notice, row), 'the rows come after it').toBe(true);
    const bars = [...document.querySelectorAll('[data-canvas-band], [role="tablist"]')]
      .filter((bar) => !row.closest('[role="region"]')?.contains(bar) || bar.closest('[data-shell="list"]') !== null);
    for (const bar of bars) expect(follows(bar, notice), `after ${bar.textContent ?? ''}`).toBe(true);
  });

  it('each read it shows can raise the notice, and «다시 시도» asks exactly that one again', async () => {
    const server = installServer(spec);
    const { client } = renderScreen(spec);
    await findRow(spec);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const shown = [...new Set(server.requests)]
      .filter((request) => [spec.listPath, ...(spec.alsoReads ?? [])].includes(request.split('?')[0] ?? '') && !/^\/managed-systems\?include_archived/.test(request));
    for (const path of [spec.listPath, ...(spec.alsoReads ?? [])]) expect(shown.some((request) => request.startsWith(path)), path).toBe(true);
    for (const request of shown) {
      server.fail(request);
      const failedBefore = new Set(client.getQueryCache().getAll().filter((query) => query.state.status === 'error'));
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(notices(), request).toHaveLength(1));
      // Two reads can ask for the same path, each under its own key. A press asks each of them once.
      const failed = client.getQueryCache().getAll()
        .filter((query) => query.state.status === 'error' && !failedBefore.has(query)).map(() => request);
      server.fail(null);
      server.requests.length = 0;
      await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(notices(), request).toHaveLength(0));
      expect(server.requests).toEqual(failed);
      await waitFor(() => expect(client.isFetching()).toBe(0));
    }
  });

  if (spec.hasPaging) {
    it('the next page waits while the whole list is read again', async () => {
      const server = installServer(spec);
      server.setMode('more');
      const { client } = renderScreen(spec);
      await findRow(spec);
      const more = await screen.findByRole('button', { name: spec.moreText ?? '더 불러오기' });
      const release = server.hold();
      act(() => { void client.invalidateQueries({ queryKey: spec.queryKeyPrefix }); });
      await waitFor(() => expect(more).toHaveAttribute('aria-disabled', 'true'));
      server.asked.length = 0;
      await userEvent.click(more);
      expect(server.asked.some((query) => query.has('cursor'))).toBe(false);
      release();
      await waitFor(() => expect(more).not.toHaveAttribute('aria-disabled', 'true'));
      expect(more.isConnected).toBe(true);
    });

    it('a focused next page control outlives the rows', async () => {
      const server = installServer(spec);
      server.setMode('more');
      const { client } = renderScreen(spec);
      await findRow(spec);
      const more = await screen.findByRole('button', { name: spec.moreText ?? '더 불러오기' });
      act(() => more.focus());
      server.setMode('empty');
      await reread(client, spec);
      await waitFor(() => expect(queryRow(spec)).toBeNull());
      await waitFor(() => expect(client.isFetching()).toBe(0));
      if (spec.isTaskBoard) {
        // The columns go with their last row, and the board itself takes the focus.
        expect(more.isConnected).toBe(false);
        expect(screen.getByRole('region', { name: 'Task 보드' })).toHaveFocus();
        return;
      }
      expect(more.isConnected && document.activeElement === more).toBe(true);
      expect(more).toHaveAttribute('aria-disabled', 'true');
    });

    it('a failed next page keeps the rows and is asked again by its own control', async () => {
      const server = installServer(spec);
      server.setMode('more-503');
      renderScreen(spec);
      const row = await findRow(spec);

      await userEvent.click(await screen.findByRole('button', { name: spec.moreText ?? '더 불러오기' }));
      const again = await screen.findByRole('button', { name: /^다시 (시도|불러오기|확인)$/ });
      expect(queryRow(spec)).toBe(row);
      expect(notices()).toHaveLength(0);
      server.asked.length = 0;
      await userEvent.click(again);
      await waitFor(() => expect(server.asked.some((query) => query.get('cursor') === 'c1')).toBe(true));
      expect(server.asked.every((query) => query.has('cursor'))).toBe(true);
    });

    it('a failed re-read leaves the next page control in place, focused and waiting', async () => {
      const server = installServer(spec);
      server.setMode('more');
      const { client } = renderScreen(spec);
      await findRow(spec);
      const more = await screen.findByRole('button', { name: spec.moreText ?? '더 불러오기' });
      act(() => more.focus());

      server.setMode('503');
      await reread(client, spec);
      await waitFor(() => expect(notices()).toHaveLength(1));
      expect(more).toHaveFocus();
      expect(more).toHaveAttribute('aria-disabled', 'true');
      server.asked.length = 0;
      await userEvent.keyboard('{Enter}');
      expect(server.asked).toHaveLength(0);
      server.setMode('more');
      await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(more).not.toHaveAttribute('aria-disabled', 'true'));
    });
  }
});

const named = (name: string) => SCREENS.find((spec) => spec.name === name) as ScreenCase;

it.each([
  ['TaskRequestsScreen', 'the count', (query: URLSearchParams) => query.get('limit') === '1', true],
  ['TaskRequestsScreen', 'the pages', (query: URLSearchParams) => query.get('limit') !== '1', false],
  ['TaskBoardScreen', 'a column', (query: URLSearchParams) => query.get('status') === 'doing', true],
] as const)('%s: a role refused to %s closes the list, and a later failure shows what the other reads kept', async (name, _read, refused, kept) => {
  const spec = named(name);
  const server = installServer(spec);
  const { client } = renderScreen(spec);
  await findRow(spec);
  server.setRule((query) => refused(query) ? 'role' : '503');
  await reread(client, spec);
  await waitFor(() => expect(queryRow(spec)).toBeNull());
  server.setMode('503');
  await reread(client, spec);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(queryRow(spec) !== null).toBe(kept);
  expect(notices()).toHaveLength(kept ? 1 : 0);
});

it.each([
  ['the count', (query: URLSearchParams) => query.get('limit') === '1'],
  ['the pages', (query: URLSearchParams) => query.get('limit') !== '1'],
] as const)('Task requests: retry asks again for %s alone', async (_name, failing) => {
  const spec = named('TaskRequestsScreen');
  const server = installServer(spec);
  const { client } = renderScreen(spec);
  await findRow(spec);
  server.setRule((query) => failing(query) ? '503' : 'ok');
  await reread(client, spec);
  await waitFor(() => expect(notices()).toHaveLength(1));
  server.setMode('ok');
  server.asked.length = 0;
  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(notices()).toHaveLength(0));
  expect(server.asked.length).toBeGreaterThan(0);
  expect(server.asked.every(failing)).toBe(true);
});

it('Findings keeps the words of its filter when the filtered list cannot be read again', async () => {
  const spec = named('FindingsScreen');
  const server = installServer(spec);
  server.setRule((query) => query.has('assignment') ? 'empty' : 'ok');
  const { client } = renderScreen(spec, { assignment: 'unassigned' });
  const words = await screen.findByText('현재 조건에 맞는 Finding이 없습니다');
  server.setRule((query) => query.has('assignment') ? '503' : 'ok');
  await reread(client, spec);
  await waitFor(() => expect(notices()).toHaveLength(1));
  expect(words).toBeInTheDocument();
  expect(screen.queryByText(spec.emptyText as RegExp)).not.toBeInTheDocument();
});

/** Only the column «진행 중» fails: the number over the board is a read of its own (`limit=1`). */
const columnFails = (others: 'ok' | 'empty') => (query: URLSearchParams) =>
  query.get('status') === 'doing' && query.get('limit') !== '1' ? '503' as const : others;

it('Task board: a column that was never read says so itself; the kept ones share the notice', async () => {
  const spec = named('TaskBoardScreen');
  const server = installServer(spec);
  server.setRule(columnFails('ok'));
  const { client } = renderScreen(spec);
  await findRow(spec);
  await within(screen.getByLabelText('진행 중 열')).findByText('이 열을 불러오지 못했습니다.');
  expect(notices()).toHaveLength(0);
  server.setMode('503');
  await reread(client, spec);
  await waitFor(() => expect(notices()).toHaveLength(1));
  expect(screen.getAllByText('이 열을 불러오지 못했습니다.')).toHaveLength(1);
  expect(within(screen.getByLabelText('검토 열')).getByText('비어있음')).toBeVisible();
});

it('Milestones: a retry brings the counts back with the rows', async () => {
  const spec = named('MilestonesScreen');
  const server = installServer(spec);
  const { client } = renderScreen(spec);
  await findRow(spec);
  const summary = screen.getByTestId('milestones-summary');
  await waitFor(() => expect(summary).not.toHaveTextContent('—'));
  server.setMode('503');
  await reread(client, spec);
  await act(() => client.invalidateQueries({ queryKey: ['milestones'] }));
  await waitFor(() => expect(notices()).toHaveLength(1));
  server.setMode('ok');
  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(notices()).toHaveLength(0));
  await waitFor(() => expect(summary).not.toHaveTextContent('—'));
});

it('Task board: an empty column that could not be read again raises the one notice, beside a column that was never read', async () => {
  const spec = named('TaskBoardScreen');
  const server = installServer(spec);
  server.setRule(columnFails('empty'));
  const { client } = renderScreen(spec);
  await within(await screen.findByLabelText('진행 중 열')).findByText('이 열을 불러오지 못했습니다.');
  expect(notices()).toHaveLength(0);
  server.setMode('503');
  await reread(client, spec);
  await waitFor(() => expect(notices()).toHaveLength(1));
  server.setRule(columnFails('empty'));
  server.asked.length = 0;
  await userEvent.click(within(notices()[0]?.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(notices()).toHaveLength(0));
  expect(server.asked.some((query) => query.get('status') === 'doing' && query.get('limit') !== '1')).toBe(false);
});

it('Task board: columns that go do not take a focus the user has moved', async () => {
  const spec = named('TaskBoardScreen');
  const server = installServer(spec);
  server.setMode('more');
  const { client } = renderScreen(spec);
  await findRow(spec);
  const more = await screen.findByRole('button', { name: '더 불러오기' });
  act(() => more.focus());
  const search = screen.getByRole('searchbox');
  act(() => search.focus());
  server.setMode('empty');
  await reread(client, spec);
  await waitFor(() => expect(screen.queryByLabelText('진행 중 열')).toBeNull());
  expect(search).toHaveFocus();
});

it('Triage panel: the analytics area options stay, and a first failure can be asked again', async () => {
  const spec = named('TriageScreen');
  installServer(spec);
  const inner = fetch;
  let areas: FailureMode = '503';
  let asked = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input), 'http://localhost').pathname !== '/analytics-areas') return inner(input, init);
    asked += 1;
    return areas === '503' ? unavailable() : json({ items: [AREA_1], page: { has_more: false } });
  }));
  const { client } = renderScreen(spec, { selected: ROW_1 });
  const reason = await screen.findByText('분석 영역을 불러오지 못했습니다.');
  areas = 'ok';
  await userEvent.click(within(reason.parentElement as HTMLElement).getByRole('button', { name: '다시 시도' }));
  const picker = await screen.findByTestId('triage-aa-picker');

  areas = '503';
  const before = asked;
  await act(() => client.invalidateQueries({ queryKey: ['analytics-areas'] }));
  await waitFor(() => expect(notices()).toHaveLength(1));
  expect(asked).toBeGreaterThan(before);
  expect(screen.getByTestId('triage-aa-picker')).toBe(picker);
});
