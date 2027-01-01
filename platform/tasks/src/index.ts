/**
 * @ap/menu-tasks — tasks group manifests (operations console Task 관리: Task Requests, Tasks board, 내 Task, Milestones and the hidden Task 목록; ADR-0081, #763).
 * The feature operator Task screens through the bridge; their feature keys follow the route tables in `@ap/feature-bridge`.
 * Task Requests owns the platform-only `detailPage=1` key for the full-page reading view. Omit it for the queue.
 * The app-declared carry set carries `managedSystem` (#1099b, replacing ADR-0081 decision 4). `focus` selects the record (06 §13).
 */
import { Flag, Inbox, ListTodo, User } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, carrySetId, groupId } from '@ap/contracts';
import { screenModule, type MenuEntry } from '@ap/kernel';

/** The app's `features` carry set (`managedSystem` list scope + `returnTo`); declared in the app's registry call, joined here per menu. */
const FEATURES_CARRY_SET = carrySetId('features');

const GROUP = groupId('tasks');
const TASK_CAPABILITY = { id: 'finding.manage' };
/** 내 Task is the one global personal screen this Consumer owns: it declares the global `myActivity` group; the app composition places it third (#1099c). */
const MY_ACTIVITY = groupId('myActivity');
const TASK_LIST_PAGE_KEY_LABELS = {
  q: { label: { ko: '검색', en: 'Search' } },
  overdue: { label: { ko: '기한', en: 'Due date' }, values: { true: { ko: '기한 지남', en: 'Overdue' } } },
  publicUpdate: { label: { ko: '담당자 답변', en: 'Public update' }, values: { missing: { ko: '담당자 답변 없음', en: 'Missing public update' } } },
  reporterUpdate: { label: { ko: '보고자 업데이트', en: 'Reporter update' }, values: { needed: { ko: '보고자 업데이트 필요', en: 'Reporter update needed' } } },
} as const;

export const manifests: MenuEntry[] = [
  {
    id: 'task-requests', group: GROUP, label: { ko: 'Task 요청', en: 'Task requests' },
    description: { ko: 'Task 요청 검토 · 승인 · 반려', en: 'Incoming Task requests · Review · Approval · Rejection' },
    path: '/flow/task-requests', icon: Inbox, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: TASK_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'reviewer', 'reviewerTeam', 'managedSystem', 'returnTo', 'detailPage'], carrySet: FEATURES_CARRY_SET,
    pageKeyLabels: {
      detailPage: { label: { ko: '보기', en: 'View' }, values: { '1': { ko: '전체 화면', en: 'Full page' } } },
    },
    component: screenModule(() => import('./pages/FeatureTaskRequests')),
  },
  {
    id: 'tasks', primary: true, group: GROUP, label: { ko: 'Task 보드', en: 'Task board' },
    description: { ko: '상태별 Task 보드 · 다음 상태 전환', en: 'Task board by status · Next-status transitions' },
    path: '/flow/tasks', icon: ListTodo, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: TASK_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'q', 'publicUpdate', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    pageKeyLabels: {
      q: TASK_LIST_PAGE_KEY_LABELS.q,
      publicUpdate: TASK_LIST_PAGE_KEY_LABELS.publicUpdate,
    },
    component: screenModule(() => import('./pages/FeatureTaskBoard')),
  },
  {
    id: 'my-tasks', group: MY_ACTIVITY, label: { ko: '내 Task', en: 'My Tasks' },
    description: { ko: '내게 배정된 Task 목록', en: 'Tasks assigned to me' },
    path: '/my-tasks', icon: User, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: { ...TASK_CAPABILITY, scopePicker: 'page' },
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'managedSystem', 'q', 'area', 'status', 'statusGroup', 'overdue', 'publicUpdate', 'reporterUpdate', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    pageKeyLabels: TASK_LIST_PAGE_KEY_LABELS,
    component: screenModule(() => import('./pages/FeatureMyTasks')),
  },
  {
    id: 'milestones', group: GROUP, label: { ko: '마일스톤', en: 'Milestones' },
    description: { ko: '마일스톤 생성 · 진행 확인', en: 'Milestone creation · Progress review' },
    path: '/flow/milestones', icon: Flag, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: TASK_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeatureMilestones')),
  },
  {
    id: 'task-list', group: GROUP, label: { ko: 'Task 목록', en: 'Task list' }, navHidden: true, parent: 'tasks',
    description: { ko: '필터별 Task 목록', en: 'Task list by filter' },
    path: '/flow/task-list', icon: ListTodo, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: TASK_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'managedSystem', 'q', 'area', 'status', 'statusGroup', 'overdue', 'publicUpdate', 'reporterUpdate', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    pageKeyLabels: TASK_LIST_PAGE_KEY_LABELS,
    component: screenModule(() => import('./pages/FeatureTaskList')),
  },
];
