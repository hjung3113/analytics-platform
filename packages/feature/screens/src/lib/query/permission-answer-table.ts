import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';

import { clearSurveyPermissionAnswer } from '../../features/surveys/policy/resultsReadDenial';
import { vocListSystem } from '../../features/voc/hooks/withdrawVocLists';
import { projectVocPermissionAnswer } from '../cross-system/clearVocConversations';
import { clearAnswer } from './refused-read';

type CacheRead = (key: QueryKey) => unknown;
type System = (query: Query, read: CacheRead) => unknown;

export function systemId(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value !== 'all' ? value.toLowerCase() : undefined;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

function recordSystem(value: unknown): unknown {
  return field(value, 'primary_managed_system_id');
}

const systemAt = (index: number): System => ({ queryKey }) => queryKey[index];
const ownSystem: System = ({ state }) => recordSystem(state.data);
const relatedSystem = (family: string, index: number): System => ({ queryKey }, read) =>
  recordSystem(read([family, queryKey[index]]));
const vocSystem = relatedSystem('voc', 1);
const surveySystem: System = ({ queryKey }, read) =>
  recordSystem(field(read(['surveys', queryKey[1]]), 'data'));

interface AnswerOwner {
  capabilities: readonly string[];
  matches: (key: QueryKey) => boolean;
  system: System;
  refusal?: 'own' | 'forbidden';
  withdraw?: (client: QueryClient, query: Query, read: CacheRead, capability: string) => void;
}

const navCountAuthority = ['voc.read', 'voc.triage', 'finding.read', 'survey.read'];

function isAffectedNavCount(capability: string, key: string): boolean {
  if (capability === 'voc.read') {
    return key === 'voc.inbox' || key === 'voc.inbox.no-link' || key === 'voc.triage' || key.startsWith('voc.tab.');
  }
  if (capability === 'voc.triage') {
    return key === 'voc.triage' || key.startsWith('voc.tab.');
  }
  if (capability === 'finding.read') {
    return key === 'findings.all' || key === 'voc.clusters';
  }
  if (capability === 'survey.read') {
    return key === 'surveys.all';
  }
  return false;
}

function withdrawNavCounts(client: QueryClient, query: Query, _read: CacheRead, capability: string): void {
  const data = query.state.data;
  const counts = field(data, 'counts');
  if (typeof counts !== 'object' || counts === null) {
    clearAnswer(client, query);
    return;
  }
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(counts)) {
    if (!isAffectedNavCount(capability, key)) next[key] = value;
  }
  void query.cancel({ silent: true });
  query.setState({ fetchStatus: 'idle' });
  query.setData({ ...(data as Record<string, unknown>), counts: next });
  query.invalidate();
}

const taskAuthority = ['finding.manage'];
const findingReadAuthority = ['finding.read'];
const vocQueueAuthority = ['voc.read', 'voc.triage'];
const vocInboxAuthority = ['voc.read'];
export const vocListAuthorities = [
  ['triage', vocQueueAuthority],
  ['inbox', vocInboxAuthority],
] as const;

const taskPickers = new Set(['backlog-picker', 'finding-link-picker', 'survey-outcome-picker']);
const milestoneViews = new Set(['list', 'counts', 'board-options', 'task-options']);

export const permissionAnswerTable: readonly AnswerOwner[] = [
  {
    capabilities: vocInboxAuthority,
    matches: ([family, view]) => family === 'vocs' && view === 'inbox',
    system: ({ queryKey }) => vocListSystem(queryKey),
    refusal: 'forbidden',
  },
  {
    capabilities: vocQueueAuthority,
    matches: ([family, view]) => family === 'vocs' && view === 'triage',
    system: ({ queryKey }) => vocListSystem(queryKey),
    refusal: 'forbidden',
  },
  {
    capabilities: navCountAuthority,
    matches: ([family]) => family === 'nav-counts',
    system: systemAt(1),
    withdraw: withdrawNavCounts,
  },
  {
    capabilities: ['voc.read', 'voc.triage'],
    matches: ([family, id, part]) => typeof id === 'string' &&
      ((family === 'voc' && part === undefined) || family === 'voc-conversation'),
    system: vocSystem,
    refusal: 'own',
    withdraw: (client, query, read, capability) =>
      projectVocPermissionAnswer(client, query, read(['voc', query.queryKey[1]]), capability === 'voc.read'),
  },
  {
    capabilities: ['voc.triage'],
    matches: ([family, , part]) => family === 'voc-public-update-candidates' ||
      (family === 'voc' && part === 'owner-candidates'),
    system: vocSystem,
    refusal: 'own',
  },
  {
    capabilities: vocQueueAuthority,
    matches: ([family]) => family === 'voc-recommendations',
    system: () => undefined,
    refusal: 'own',
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'task',
    system: ownSystem,
    refusal: 'own',
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'milestone',
    system: ownSystem,
  },
  {
    capabilities: taskAuthority,
    matches: ([family, kind]) => family === 'progress-notes' && kind === 'task',
    system: relatedSystem('task', 2),
    refusal: 'own',
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'finding-owner-candidates',
    system: relatedSystem('finding', 2),
    refusal: 'own',
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'task-assignee-candidates',
    system: systemAt(2),
  },
  {
    capabilities: taskAuthority,
    matches: ([family, view, , kind]) => family === 'tasks' &&
      (kind === 'pages' || taskPickers.has(String(view))),
    system: systemAt(2),
  },
  {
    capabilities: taskAuthority,
    matches: ([family, view]) => family === 'tasks' && (view === 'board' || view === 'board-summary'),
    system: ({ queryKey }) => field(queryKey[2], 'managedSystem'),
  },
  {
    capabilities: taskAuthority,
    matches: ([family, filter]) => family === 'tasks' && typeof field(filter, 'milestone_id') === 'string',
    system: ({ queryKey }, read) => recordSystem(read(['milestone', field(queryKey[1], 'milestone_id')])),
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'milestones',
    system: ({ queryKey }) => milestoneViews.has(String(queryKey[1])) ? queryKey[2] : queryKey[1],
  },
  {
    capabilities: taskAuthority,
    matches: ([family]) => family === 'home-my-tasks',
    system: systemAt(2),
  },
  {
    capabilities: findingReadAuthority,
    matches: ([family, , part]) => family === 'finding' && part === undefined,
    system: ownSystem,
  },
  {
    capabilities: findingReadAuthority,
    matches: ([family, , part]) => family === 'finding' && part === 'evidence-highlights',
    system: relatedSystem('finding', 1),
  },
  {
    capabilities: findingReadAuthority,
    matches: ([family, kind]) => family === 'progress-notes' && kind === 'finding',
    system: relatedSystem('finding', 2),
    refusal: 'own',
  },
  {
    capabilities: findingReadAuthority,
    matches: ([family, view]) => family === 'findings' &&
      (view === 'pages' || view === 'total' || (typeof view === 'object' && view !== null)),
    system: ({ queryKey }) => field(typeof queryKey[1] === 'string' ? queryKey[2] : queryKey[1], 'managedSystemId'),
  },
  {
    capabilities: ['survey.read'],
    matches: ([family, view]) => family === 'surveys' &&
      (view === undefined || (typeof view === 'object' && view !== null)),
    system: ({ queryKey }) => field(queryKey[1], 'managedSystemId'),
  },
  {
    capabilities: ['survey.read'],
    matches: ([family, view]) => family === 'findings' && view === 'survey-evidence-catalog',
    system: () => undefined,
  },
  {
    capabilities: ['survey.read'],
    matches: ([family, id, part]) => family === 'surveys' && typeof id === 'string' &&
      id !== 'participation' && id !== 'results-read-denial' && part === undefined,
    system: surveySystem,
    refusal: 'own',
  },
  {
    capabilities: ['survey.read'],
    matches: ([family, , part]) => family === 'surveys' && (part === 'results' || part === 'outcome-read'),
    system: surveySystem,
    refusal: 'own',
    withdraw: clearSurveyPermissionAnswer,
  },
  {
    capabilities: ['survey.manage', 'survey.read'],
    matches: ([family]) => family === 'survey-copy-source' || family === 'survey-copy-sources',
    system: ({ queryKey, state }) => queryKey[0] === 'survey-copy-source' ? recordSystem(state.data) : queryKey[1],
  },
  {
    capabilities: ['survey.manage'],
    matches: ([family]) => family === 'survey-templates',
    system: systemAt(1),
  },
];

export function taskDependentKeys(key: QueryKey, answer: unknown): QueryKey[] {
  const milestoneId = field(answer, 'milestone_id');
  return [
    ['progress-notes', 'task', key[1]],
    ...(typeof milestoneId === 'string' ? [['milestone', milestoneId]] : []),
  ];
}
