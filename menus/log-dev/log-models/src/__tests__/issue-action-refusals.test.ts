import { expect, it } from 'vitest';
import { actions } from '../endpoints';

it('opts exactly the nine Issue actions into protected reads on not_found (#4201)', () => {
  const optedIn = Object.entries(actions).filter(([, action]) =>
    action.invalidatesOnRefusal?.outcomes?.includes('not_found')
    && action.invalidates.some(endpoint => ['logLifecycle.validationIssueDetail', 'logLifecycle.validationIssueActivity'].includes(endpoint.id)),
  );
  expect(optedIn.map(([name]) => name).sort()).toEqual([
    'roundDiscussionComment', 'validationIssueAttachFiles', 'validationIssueChangeState', 'validationIssueComment',
    'validationIssueCorrect', 'validationIssueDeleteFile', 'validationIssueLinkEvidence', 'validationIssueLinkOccurrence',
    'validationIssueRegister',
  ]);
  for (const [name, action] of optedIn) {
    expect(action.id).toBe(`logLifecycle.${name}`);
    expect(action.invalidatesOnRefusal).toEqual({ outcomes: ['not_found'] });
  }
  expect(Object.keys(actions).filter(name => actions[name]?.invalidatesOnRefusal?.outcomes?.includes('not_found')).sort())
    .toEqual(['itemDecide', ...optedIn.map(([name]) => name).sort(), 'vfItemCreateIssue', 'vfItemLinkIssue']);
  expect(actions.itemDecide?.invalidatesOnRefusal?.outcomes).toEqual(['forbidden', 'not_found']);
});

it('opts both VF issue actions into protected reads on refusal', () => {
  for (const name of ['vfItemCreateIssue', 'vfItemLinkIssue']) {
    expect(actions[name]?.invalidatesOnRefusal).toEqual({ outcomes: ['forbidden', 'not_found'] });
    expect(actions[name]?.invalidates.map(endpoint => endpoint.id)).toEqual(['logLifecycle.vfReviewItems']);
  }
});
