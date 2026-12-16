import { expect, expectTypeOf, it } from 'vitest';

import { builtInMenuContributions } from '../../../menu-contributions.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { IssueState } from '../domain/validation-issue-states.js';
import { createValidationIssueService } from '../validation-issue-service.js';
import type { validationIssueActions } from '../validation-issue-actions.js';
import type { vfItemIssueActions } from '../vf-item-issue-actions.js';

const names = [
  'validationIssueRegister', 'validationIssueLinkOccurrence', 'validationIssueLinkEvidence',
  'validationIssueComment', 'validationIssueCorrect', 'validationIssueChangeState',
  'validationIssueAttachFiles', 'validationIssueDeleteFile', 'roundDiscussionComment',
  'vfItemCreateIssue', 'vfItemLinkIssue',
];

type Id = { id: string };
type Issue = Id & { issueId: string };
type Count = Issue & { count: number };
type Occurrence = Issue & { added: boolean };
type Transition = Issue & { seq: number; state: IssueState };

it('keeps each issue producer tied to its operation receipt', () => {
  const service = createValidationIssueService({
    get db(): never { throw new Error('Inspecting the producer type must not read the database'); },
  });
  expectTypeOf(service.handle<'create'>).returns.resolves.toEqualTypeOf<Id>();
  expectTypeOf(service.handle<'commentRound'>).returns.resolves.toEqualTypeOf<Id>();
  expectTypeOf(service.handle<'commentIssue' | 'correctField' | 'deleteFile'>).returns.resolves.toEqualTypeOf<Issue>();
  expectTypeOf(service.handle<'attachFiles' | 'linkEvidence'>).returns.resolves.toEqualTypeOf<Count>();
  expectTypeOf(service.handle<'linkOccurrence'>).returns.resolves.toEqualTypeOf<Occurrence>();
  expectTypeOf(service.handle<'changeState'>).returns.resolves.toEqualTypeOf<Transition>();
});

type IssueResult = Awaited<ReturnType<ReturnType<typeof validationIssueActions>[number]['handle']>>;
type VfResult = Awaited<ReturnType<ReturnType<typeof vfItemIssueActions>[number]['handle']>>;

it('retains the successful producer result types across the translated declarations', () => {
  expectTypeOf<IssueResult['data']>().toEqualTypeOf<Id | Issue | Count | Occurrence | Transition>();
  expectTypeOf<IssueResult['version']>().toEqualTypeOf<string | null>();
  expectTypeOf<VfResult>().toEqualTypeOf<{ data: { issueId: string }; version: string }>();
});

it.each(names)('registers the translated typed handle for %s', name => {
  const registry = createMenuDispatchRegistry(builtInMenuContributions({
    logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
  } as never));
  const id = `logLifecycle.${name}`;
  expect(hasTypedHandler(defined(registry.action(id), id)), id).toBe(true);
});
