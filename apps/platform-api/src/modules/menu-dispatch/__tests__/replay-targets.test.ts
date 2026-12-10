import { expect, it } from 'vitest';

import { eqvContribution } from '../../eqv/index.js';
import { improvementItemsContribution } from '../../improvement-items/item-endpoints.js';
import { logDatasetsContribution } from '../../log-datasets/index.js';
import { investigationContribution } from '../../log-explorer/index.js';
import { logKnowledgeContribution } from '../../log-knowledge/catalog-endpoints.js';
import { logLifecycleContribution } from '../../log-lifecycle/index.js';
import { createMenuDispatchRegistry } from '../registry.js';
import type { ReplayTarget } from '../types.js';

type Ref = readonly [kind: string, id: string];
type Sample = readonly [name: string, input: Record<string, unknown>, receipt: unknown, targets: readonly Ref[], nonTargets?: readonly string[]];

const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(n => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string, string, string, string];
const same = (names: string[], kind: string, key = 'id'): Sample[] =>
  names.map(name => [name, { [key]: a }, {}, [[kind, a]]]);
const revision = JSON.stringify([a, 'r2']);
const suiteItems = [{ datasetId: b, datasetRevisionId: c, baselineId: d }];
const suiteTargets = [['datasets.dataset', b], ['datasets.revision', c], ['datasets.baseline', d]] as const;
const proposal = { ownerModelId: b, ownerSoftwareId: c, subjects: [{ modelId: d }] };
const proposalTargets = [['knowledge.model', b], ['knowledge.software', c], ['knowledge.model', d]] as const;

const samples: Record<string, readonly Sample[]> = {
  eqv: [
    ['saveDraft', { layoutId: a }, { id: b, layoutId: a }, [['eqv.draft', a], ['eqv.draftRow', b]]],
    ['publishRevision', { layoutId: a }, { id: b, layoutId: a }, [['eqv.draft', a], ['eqv.revisionRow', b]]],
    ['promoteTemplate', { layoutId: a, revision: 'r2', templateId: b }, { id: c, templateId: b }, [['eqv.revision', revision], ['eqv.template', b], ['eqv.templateRow', c]]],
    ['saveAliasRules', { vendorId: a, modelId: b }, { id: c }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.alias_rules', c]]],
    ['saveTypeDictionary', { equipmentId: 'EQ-01' }, { id: a }, [['eqv.equipment', 'EQ-01'], ['eqv.type_dictionary', a]]],
    ['publishMapping', { layoutId: a, layoutRevision: 'r2', equipmentId: 'EQ-01' }, { bindingId: b }, [['eqv.equipment', 'EQ-01'], ['eqv.revision', revision], ['eqv.binding', b]]],
    ['importSampleWindow', { equipmentId: 'EQ-01', uploadId: a }, {}, [['eqv.equipment', 'EQ-01']], [a]],
    ...same(['replaceSampleWindow', 'retireSampleWindow'], 'eqv.equipment', 'equipmentId'),
    ['registerEquipment', { vendorId: a, modelId: b, equipmentId: 'EQ-01' }, { equipmentId: 'EQ-01' }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.equipment', 'EQ-01']]],
  ],
  improvement: [
    ['itemCreate', { assigneeId: b }, { itemId: a }, [['improvement.item', a]], [b]],
    ...same(['itemUpdate', 'itemSetStatus', 'itemReopen'], 'improvement.item', 'itemId'),
    ['itemAssign', { itemId: a, assigneeId: b }, {}, [['improvement.item', a]], [b]],
    ['itemLinkQuest', { itemId: a, questId: b }, {}, [['improvement.item', a]], [b]],
  ],
  logDataset: [
    ['datasetCreate', {}, { datasetId: a }, [['datasets.dataset', a]]],
    ...same(['datasetUpdate', 'datasetArchive'], 'datasets.dataset'),
    ['revisionCreate', { datasetId: a }, { revisionId: b }, [['datasets.dataset', a], ['datasets.revision', b]]],
    ['candidateCreate', { roundId: a }, { candidateId: b }, [['lifecycle.round', a], ['datasets.candidate', b]]],
    ['candidateDecide', { id: a }, { datasetId: b, revisionId: c }, [['datasets.candidate', a], ['datasets.dataset', b], ['datasets.revision', c]]],
    ['baselineDraftCreate', { datasetRevisionId: a }, { baselineId: b }, [['datasets.revision', a], ['datasets.baseline', b]]],
    ...same(['baselineUpdateDraft'], 'datasets.baseline'),
    ['baselineApprove', { id: a }, { baselineId: a, supersededBaselineId: b }, [['datasets.baseline', a], ['datasets.baseline', b]]],
    ['suiteCreate', { items: suiteItems }, { suiteId: a }, [...suiteTargets, ['datasets.suite', a]]],
    ['suiteUpdate', { id: a, items: suiteItems }, {}, [['datasets.suite', a], ...suiteTargets]],
    // The run receipt judge checks the datasets of all stored pins. Child row and request ids are carried with those pins.
    ['suiteRun', { suiteId: a, idempotencyKey: f }, { suiteRunId: b, items: [{ id: c, datasetId: d, requestId: e }] }, [['datasets.suite', a], ['datasets.runReceipt', b]], [c, d, e, f]],
    ['reviewLabelAdd', { suiteRunId: a, datasetRevisionId: b }, { labelId: c }, [['datasets.run', a], ['datasets.revision', b]], [c]],
  ],
  logExplorer: [
    ['investigationCreate', { roundId: a }, { id: b }, [['explorer.round', a], ['explorer.investigation', b]]],
    ...same(['investigationUpdate', 'investigationArchive', 'evidenceAdd', 'evidenceRemove'], 'explorer.investigation'),
    ['evidenceHandoff', { id: a, target: { kind: 'round', roundId: b } }, { targetKind: 'round', targetId: c }, [['explorer.investigation', a], ['explorer.round', b], ['explorer.round', c]]],
    ['evidenceHandoff', { id: a, target: { kind: 'knowledgeDraft', draftId: b, owner: { modelId: c, softwareId: d } } }, { targetKind: 'knowledgeDraft', targetId: e }, [['explorer.investigation', a], ['knowledge.model', c], ['knowledge.software', d], ['explorer.draft', b], ['explorer.draft', e]]],
  ],
  logKnowledge: [
    ...['vendor', 'process', 'model', 'software'].flatMap((kind): Sample[] => {
      const parent = kind === 'model' ? { vendorId: b, processIds: [c] } : kind === 'software' ? { modelId: b } : {};
      const parents: Ref[] = kind === 'model' ? [['knowledge.vendor', b], ['knowledge.process', c]] : kind === 'software' ? [['knowledge.model', b]] : [];
      return [
        [`${kind}Create`, parent, { id: a }, [...parents, [`knowledge.${kind}`, a]]],
        [`${kind}Update`, { ...parent, id: a }, { id: a }, [...parents, [`knowledge.${kind}`, a]]],
        ...same([`${kind}SetActive`], `knowledge.${kind}`),
      ];
    }),
    ['itemCreate', proposal, { id: a }, [...proposalTargets, ['knowledge.item', a]]],
    ['itemRevise', { id: a, subjects: [{ modelId: b }] }, { id: a }, [['knowledge.item', a], ['knowledge.model', b]]],
    ['itemDerive', { sourceItemId: a, ownerModelId: b, ownerSoftwareId: c }, { id: d }, [['knowledge.item', a], ['knowledge.model', b], ['knowledge.software', c], ['knowledge.item', d]]],
    ...same(['itemAssess', 'itemSetArchived', 'itemComment'], 'knowledge.item'),
    ['itemAttachFiles', { id: a, attachmentIds: [b] }, { id: a }, [['knowledge.item', a]], [b]],
    ['itemDeleteFile', { id: a, attachmentId: b }, { itemId: c, id: d }, [['knowledge.item', a], ['knowledge.item', c]], [b, d]],
    ['draftCreate', { targetItemId: a, proposal }, { id: e }, [['knowledge.item', a], ...proposalTargets, ['knowledge.draft', e]]],
    ['draftUpdate', { id: a, proposal }, { id: a }, [['knowledge.draft', a], ...proposalTargets]],
    ...same(['draftSubmit', 'draftWithdraw', 'draftReject', 'draftRequestChanges'], 'knowledge.draft'),
    ['draftApprove', { id: a }, { draftId: a, itemId: b }, [['knowledge.draft', a], ['knowledge.item', b]]],
    ['specDraftCreate', { modelId: a }, { revisionId: b }, [['knowledge.model', a], ['knowledge.specRevision', b]]],
    ...same(['specDraftSave', 'specPublish', 'specReject'], 'knowledge.specRevision', 'revisionId'),
    ['specChangeAdd', { modelId: a, softwareId: b, endsBeforeSoftwareId: c }, { changeId: d }, [['knowledge.model', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', d]]],
    ['specChangeRetire', { changeId: a, replacement: { softwareId: b, endsBeforeSoftwareId: c } }, { changeId: a, replacementChangeId: d }, [['knowledge.specChange', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', d]]],
    ...same(['specChangeConfirm'], 'knowledge.specChange', 'changeId'),
    ['conceptPropose', { modelId: a, conceptId: b, pairWith: { modelId: c } }, { conceptId: b, mappingId: d, pairMappingId: e }, [['knowledge.model', a], ['knowledge.concept', b], ['knowledge.model', c], ['knowledge.mapping', d], ['knowledge.mapping', e]]],
    ...same(['conceptConfirm', 'conceptReject'], 'knowledge.mapping', 'mappingId'),
    ...same(['importMap', 'importValidate', 'importCancel', 'importApply'], 'knowledge.importJob', 'jobId'),
    ['importResolve', { jobId: a, resolutions: [{ rowNo: 1, resolution: 'map', mapTargetId: c }] }, { jobId: a }, [['knowledge.importJob', a], ['knowledge.importMapTarget', JSON.stringify([a, c])]]],
    ['importPaste', {}, { jobId: a }, [['knowledge.importJob', a]]],
    ['linkTopView', { modelId: b, fromSoftwareId: c, layoutId: a, revision: 'r2' }, {}, [['knowledge.model', b], ['knowledge.software', c], ['eqv.revision', revision]]],
    ['unlinkTopView', { modelId: a, fromSoftwareId: b }, {}, [['knowledge.model', a], ['knowledge.software', b]]],
    ['accessModeSet', { targetId: a }, {}, [], [a]],
    ['accessRuleAdd', { targetId: a, actorId: b }, { ruleId: c }, [], [a, b, c]],
    ['accessRuleRevoke', { ruleId: a }, {}, [], [a]],
    ['searchIndexRequeue', {}, {}, []],
  ],
  logLifecycle: [
    ['projectCreate', { modelId: a, softwareId: b }, { projectId: c }, [['knowledge.model', a], ['knowledge.software', b], ['lifecycle.project', c]]],
    ...same(['projectSetStage', 'projectReopen'], 'lifecycle.project'),
    ['projectUpdate', { id: a, softwareId: b }, {}, [['lifecycle.project', a], ['knowledge.software', b]]],
    ['roundOpen', { projectId: a }, { roundId: b }, [['lifecycle.project', a], ['lifecycle.round', b]]],
    ...same(['roundClose'], 'lifecycle.round'),
    ['roundEvidenceAttach', { roundId: a, attachmentIds: [b] }, { roundId: a }, [['lifecycle.round', a]], [b]],
    ['requestCreate', { roundId: a }, { requestId: b }, [['lifecycle.round', a], ['lifecycle.request', b]]],
    ...same(['requestCancel', 'requestRestore'], 'lifecycle.request'),
    ['queueSettingsUpdate', {}, {}, []],
    ['excerptAccessSet', { id: a, actorId: b }, {}, [], [a, b]],
    ['excerptDelete', { scope: 'round', id: a }, {}, [['lifecycle.round', a]]],
    ['excerptDelete', { scope: 'attempt', id: a }, {}, [['lifecycle.attempt', a]]],
    ...same(['gateDecide', 'roundDiscussionComment'], 'lifecycle.round', 'roundId'),
    ['validationIssueRegister', { projectId: a, firstRoundId: b }, { id: c }, [['lifecycle.project', a], ['lifecycle.round', b], ['lifecycle.issue', c]]],
    ...same(['validationIssueComment', 'validationIssueCorrect', 'validationIssueAttachFiles'], 'lifecycle.issue', 'issueId'),
    ['validationIssueDeleteFile', { issueId: a, attachmentId: b }, { issueId: a, id: c }, [['lifecycle.issue', a]], [b, c]],
    ['validationIssueLinkOccurrence', { issueId: a, roundId: b }, { id: c, issueId: a }, [['lifecycle.issue', a], ['lifecycle.round', b], ['lifecycle.occurrence', c]]],
    ['validationIssueLinkEvidence', { issueId: a, occurrenceId: b, attemptId: c }, { issueId: a }, [['lifecycle.issue', a], ['lifecycle.occurrence', b], ['lifecycle.attempt', c]]],
    ['validationIssueChangeState', { issueId: a, duplicateOfIssueId: b, occurrenceId: c }, { issueId: a }, [['lifecycle.issue', a], ['lifecycle.occurrence', c], ['lifecycle.issue', b]]],
    ...same(['projectMaterialAttach', 'projectMaterialDelete'], 'lifecycle.project', 'projectId'),
    ...same(['itemDecide'], 'lifecycle.request', 'requestId'),
    ['vfItemCreateIssue', { requestId: a, itemId: c }, { issueId: b }, [['lifecycle.vfIssueRequest', a], ['lifecycle.issue', b]], [c]],
    ['vfItemLinkIssue', { requestId: a, issueId: b, itemId: d }, { issueId: c }, [['lifecycle.vfIssueRequest', a], ['lifecycle.issue', b], ['lifecycle.issue', c]], [d]],
    ['vfFollowupCreate', { requestId: a }, { requestId: a, followupId: b }, [['lifecycle.request', a], ['lifecycle.followup', b]]],
    ...same(['vfFollowupCancel'], 'lifecycle.followup', 'followupId'),
  ],
};

const deps = { db: {}, checkService: {}, handoff: {} } as never;
const registry = () => createMenuDispatchRegistry([
  eqvContribution(deps), improvementItemsContribution(deps), logDatasetsContribution(deps),
  investigationContribution(deps), logKnowledgeContribution(deps), logLifecycleContribution(deps),
]);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuidValues(value: unknown): string[] {
  if (typeof value === 'string') return uuid.test(value) ? [value] : [];
  return value && typeof value === 'object' ? Object.values(value).flatMap(uuidValues) : [];
}
const targetValues = ({ kind, id }: ReplayTarget) => ['eqv.revision', 'knowledge.importMapTarget'].includes(kind) ? uuidValues(JSON.parse(id)) : uuidValues(id);

it.each(Object.entries(samples))('%s declares every sampled request and receipt target in order', (prefix, entries) => {
  const r = registry();
  for (const [name, input, receipt, targets, nonTargets = []] of entries) {
    const action = r.action(`${prefix}.${name}`);
    expect(action, name).toBeDefined();
    const actual = action?.replayTargets(input, receipt) ?? [];
    expect(actual, name).toEqual(targets.map(([kind, id]) => ({ kind, id })));
    expect(new Set(uuidValues([input, receipt])), name).toEqual(new Set([...actual.flatMap(targetValues), ...nonTargets]));
  }
});

it('registers a tested extractor for every action, pins exemptions and supplies every sampled judge', () => {
  const r = registry();
  const covered = new Set(Object.entries(samples).flatMap(([prefix, entries]) => entries.map(([name]) => `${prefix}.${name}`)));
  expect(covered).toEqual(new Set(r.actionIds));
  const exemptions = r.actionIds.filter(id => {
    const extractor = r.action(id)?.replayTargets;
    expect(typeof extractor, id).toBe('function');
    return extractor && 'reason' in extractor && typeof extractor.reason === 'string' && extractor.reason.length > 0;
  });
  expect(exemptions.sort()).toEqual([
    'logKnowledge.accessModeSet', 'logKnowledge.accessRuleAdd', 'logKnowledge.accessRuleRevoke',
    'logKnowledge.searchIndexRequeue', 'logLifecycle.excerptAccessSet', 'logLifecycle.queueSettingsUpdate',
  ]);
  for (const entries of Object.values(samples)) {
    for (const [, , , targets] of entries) {
      for (const [kind] of targets) expect(typeof r.replayJudge(kind), kind).toBe('function');
    }
  }
});
