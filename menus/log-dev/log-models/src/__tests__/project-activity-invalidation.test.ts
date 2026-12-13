import { describe, expect, it } from 'vitest';
import { actions, PROJECT_ACTIVITY_INVALIDATED_BY } from '../endpoints';

const ACTIVITY_ACTIONS_BY_MENU = {
  'log-models': [
    'projectCreate',
    'projectSetStage',
    'projectReopen',
    'projectUpdate',
    'roundOpen',
    'roundClose',
    'gateDecide',
    'roundResultSend',
    'roundLogFileDelete',
    'validationIssueRegister',
    'validationIssueComment',
    'validationIssueCorrect',
    'validationIssueLinkOccurrence',
    'validationIssueLinkEvidence',
    'roundDiscussionComment',
    'validationIssueAttachFiles',
    'validationIssueDeleteFile',
    'validationIssueChangeState',
    'projectMaterialAttach',
    'projectMaterialDelete',
  ],
  'log-validation-requests': [
    'requestCreate',
    'requestCancel',
    'requestRestore',
  ],
  'log-model-round': [
    'itemDecide',
    'vfFollowupCreate',
    'vfFollowupCancel',
    'vfItemCreateIssue',
    'vfItemLinkIssue',
  ],
} as const;

describe('projectActivity invalidation coverage (C1 / #4133)', () => {
  it('connects every lifecycle write that moves projectActivity to PROJECT_ACTIVITY_INVALIDATED_BY', () => {
    const watched = new Set<string>(PROJECT_ACTIVITY_INVALIDATED_BY);
    for (const [menuId, names] of Object.entries(ACTIVITY_ACTIONS_BY_MENU)) {
      for (const name of names) {
        const spec = actions[name];
        expect(spec, name).toBeDefined();
        expect(spec!.menuId, name).toBe(menuId);
        const ids = spec!.invalidates.map(endpoint => endpoint.id);
        expect(ids.some(id => watched.has(id)), `${name} invalidates ${ids.join(', ')}`).toBe(true);
        if (menuId === 'log-models') {
          expect(ids, name).toContain('logLifecycle.models');
        }
      }
    }
    expect(watched.has('logExplorer.handoffCheck')).toBe(true);
  });
});
