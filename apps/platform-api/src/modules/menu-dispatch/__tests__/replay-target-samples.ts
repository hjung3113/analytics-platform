import { expect } from 'vitest';

// UUID-bearing projections of successful action receipts. The integration suites check the table against the HTTP wire.
type Ref = readonly [kind: string, id: string];
type Sample = readonly [name: string, input: Record<string, unknown>, receipt: unknown, targets: readonly Ref[], nonTargets?: Readonly<Record<string, string>>];

const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(n => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string, string, string, string];
const same = (names: string[], kind: string, key = 'id', receiptKey?: string): Sample[] =>
  names.map(name => receiptKey
    ? [name, { [key]: a }, { [receiptKey]: b }, [[kind, a], [kind, b]]]
    : [name, { [key]: a }, {}, [[kind, a]]]);
const layoutId = 'layout-demo';
const revisionId = `sha256:${'a'.repeat(64)}`;
const revision = JSON.stringify([layoutId, revisionId]);
const suiteItems = [{ datasetId: b, datasetRevisionId: c, baselineId: d }];
const suiteTargets = [['datasets.dataset', b], ['datasets.revision', c], ['datasets.baseline', d]] as const;
const proposal = { ownerModelId: b, ownerSoftwareId: c, subjects: [{ modelId: d }] };
const proposalTargets = [['knowledge.model', b], ['knowledge.software', c], ['knowledge.model', d]] as const;

export const samples: Record<string, readonly Sample[]> = {
  eqv: [
    ['saveDraft', { layoutId }, { id: b, layoutId }, [['eqv.draft', layoutId], ['eqv.draftRow', b]]],
    ['publishRevision', { layoutId }, { id: b, layoutId }, [['eqv.draft', layoutId], ['eqv.revisionRow', b]]],
    ['promoteTemplate', { layoutId, revision: revisionId, templateId: 'template-demo' }, { id: c, templateId: 'template-demo' }, [['eqv.revision', revision], ['eqv.template', 'template-demo'], ['eqv.templateRow', c]]],
    ['saveAliasRules', { vendorId: a, modelId: b }, { id: c }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.alias_rules', c]]],
    ['saveTypeDictionary', { equipmentId: 'EQ-01' }, { id: a }, [['eqv.equipment', 'EQ-01'], ['eqv.type_dictionary', a]]],
    ['publishMapping', { layoutId, layoutRevision: revisionId, equipmentId: 'EQ-01' }, { bindingId: b }, [['eqv.equipment', 'EQ-01'], ['eqv.revision', revision], ['eqv.binding', b]]],
    ['importSampleWindow', { equipmentId: 'EQ-01', uploadId: a }, {}, [['eqv.equipment', 'EQ-01']], { 'input.uploadId': 'Consumed upload intake reference.' }],
    ...(['replaceSampleWindow', 'retireSampleWindow'] as const).map((name): Sample => [name, { equipmentId: 'EQ-01' }, { equipmentId: 'EQ-01' }, [['eqv.equipment', 'EQ-01']]]),
    ['registerEquipment', { vendorId: a, modelId: b, equipmentId: 'EQ-01' }, { equipmentId: 'EQ-01' }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.equipment', 'EQ-01']]],
  ],
  improvement: [
    ['itemCreate', { assigneeId: b }, { itemId: a }, [['improvement.item', a]], { 'input.assigneeId': 'Workspace assignee metadata.' }],
    ...same(['itemUpdate', 'itemSetStatus', 'itemReopen'], 'improvement.item', 'itemId'),
    ['itemAssign', { itemId: a, assigneeId: b }, {}, [['improvement.item', a]], { 'input.assigneeId': 'Workspace assignee metadata.' }],
    ['itemLinkQuest', { itemId: a, questId: b }, {}, [['improvement.item', a]], { 'input.questId': 'Workspace Quest link metadata.' }],
  ],
  logDataset: [
    ['datasetCreate', {}, { datasetId: a }, [['datasets.dataset', a]]],
    ...same(['datasetUpdate', 'datasetArchive'], 'datasets.dataset'),
    ['revisionCreate', { datasetId: a }, { revisionId: b }, [['datasets.dataset', a], ['datasets.revision', b]]],
    ['candidateCreate', { roundId: a }, { candidateId: b, version: '1' }, [['datasets.candidate', b]],
      { 'input.roundId': 'Optional provenance pointer accepted without resolving a Round.' }],
    ['candidateDecide', { id: a }, { datasetId: b, revisionId: c }, [['datasets.candidate', a], ['datasets.dataset', b], ['datasets.revision', c]]],
    ['baselineDraftCreate', { datasetRevisionId: a }, { baselineId: b }, [['datasets.revision', a], ['datasets.baseline', b]]],
    ...same(['baselineUpdateDraft'], 'datasets.baseline'),
    ['baselineApprove', { id: a }, { version: '2', supersededBaselineId: b, selfApproved: false }, [['datasets.baseline', a], ['datasets.baseline', b]]],
    ['suiteCreate', { items: suiteItems }, { suiteId: a }, [...suiteTargets, ['datasets.suite', a]]],
    ['suiteUpdate', { id: a, items: suiteItems }, {}, [['datasets.suite', a], ...suiteTargets]],
    ['suiteRun', { suiteId: a, idempotencyKey: f }, {
      suiteRunId: b, replayed: false, itemCount: 1,
      items: [{ id: c, ordinal: 1, datasetId: d, datasetRevisionId: e, baselineId: f, requestId: a, baselineStale: false }],
    }, [['datasets.suite', a], ['datasets.runReceipt', b]], {
      'input.idempotencyKey': 'Suite retry key.',
      'receipt.items[].id': 'Immutable pin included in the all-items receipt check.',
      'receipt.items[].datasetId': 'The all-items receipt check directly judges every pin’s Dataset.',
      'receipt.items[].datasetRevisionId': 'Immutable pin FK inherits the checked Dataset’s visibility.',
      'receipt.items[].baselineId': 'Immutable pin FK inherits the checked Dataset’s visibility.',
      'receipt.items[].requestId': 'Suite-backed Request inherits the checked Dataset’s visibility.',
    }],
    ['reviewLabelAdd', { suiteRunId: a, datasetRevisionId: b, ordinal: 1 }, { labelId: c, at: '2026-01-01T00:00:00Z' },
      [['datasets.reviewLabel', JSON.stringify([c, a, b, 1])]]],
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
        [`${kind}Update`, { ...parent, id: a }, { id: d }, [...parents, [`knowledge.${kind}`, a], [`knowledge.${kind}`, d]]],
        ...same([`${kind}SetActive`], `knowledge.${kind}`, 'id', 'id'),
      ];
    }),
    ['itemCreate', proposal, { id: a }, [...proposalTargets, ['knowledge.item', a]]],
    ['itemRevise', { id: a, subjects: [{ modelId: b }] }, { id: c }, [['knowledge.item', a], ['knowledge.model', b], ['knowledge.item', c]]],
    ['itemDerive', { sourceItemId: a, ownerModelId: b, ownerSoftwareId: c }, { id: d }, [['knowledge.item', a], ['knowledge.model', b], ['knowledge.software', c], ['knowledge.item', d]]],
    ...same(['itemAssess', 'itemSetArchived'], 'knowledge.item', 'id', 'id'),
    ['itemComment', { id: a }, { commentId: b }, [['knowledge.item', a]],
      { 'receipt.commentId': 'Append-only comment visible through its checked Item.' }],
    ['itemAttachFiles', { id: a, attachmentIds: [b] }, { id: c, count: 1 }, [['knowledge.item', a], ['knowledge.item', c]],
      { 'input.attachmentIds[]': 'Consumed file intake IDs. The receipt returns the checked Item and count.' }],
    ['itemDeleteFile', { id: a, attachmentId: b }, { itemId: c, id: d }, [['knowledge.item', a], ['knowledge.item', c]], { 'input.attachmentId': 'Removed file named by the caller.', 'receipt.id': 'Append-only deletion event of the checked Item.' }],
    ['draftCreate', { targetItemId: a, proposal }, { id: e }, [['knowledge.item', a], ...proposalTargets, ['knowledge.draft', e]]],
    ['draftUpdate', { id: a, proposal }, { id: e }, [['knowledge.draft', a], ...proposalTargets, ['knowledge.draft', e]]],
    ...same(['draftSubmit', 'draftWithdraw'], 'knowledge.draft', 'id', 'id'),
    ...(['draftReject', 'draftRequestChanges'] as const).map((name): Sample =>
      [name, { id: a }, { draftId: c, reviewId: b, status: name === 'draftReject' ? 'rejected' : 'changes_requested' },
        [['knowledge.draft', a], ['knowledge.draft', c]], { 'receipt.reviewId': 'Append-only review record visible through its checked Draft.' }]),
    ['draftApprove', { id: a }, { draftId: d, itemId: b, reviewId: c, itemNo: 1, revisionNo: 1 },
      [['knowledge.draft', a], ['knowledge.draft', d], ['knowledge.item', b]], { 'receipt.reviewId': 'Append-only review record visible through its checked Draft.' }],
    ['specDraftCreate', { modelId: a }, { revisionId: b }, [['knowledge.model', a], ['knowledge.specRevision', b]]],
    ...same(['specDraftSave', 'specPublish', 'specReject'], 'knowledge.specRevision', 'revisionId', 'revisionId'),
    ['specChangeAdd', { modelId: a, softwareId: b, endsBeforeSoftwareId: c }, { changeId: d }, [['knowledge.model', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', d]]],
    ['specChangeRetire', { changeId: a, replacement: { softwareId: b, endsBeforeSoftwareId: c } }, { changeId: e, replacementChangeId: d }, [['knowledge.specChange', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', e], ['knowledge.specChange', d]]],
    ...same(['specChangeConfirm'], 'knowledge.specChange', 'changeId', 'changeId'),
    ['conceptPropose', { modelId: a, conceptId: b, pairWith: { modelId: c } }, { conceptId: f, mappingId: d, pairMappingId: e }, [['knowledge.model', a], ['knowledge.concept', b], ['knowledge.model', c], ['knowledge.concept', f], ['knowledge.mapping', d], ['knowledge.mapping', e]]],
    ...same(['conceptConfirm', 'conceptReject'], 'knowledge.mapping', 'mappingId', 'mappingId'),
    ...same(['importMap', 'importValidate', 'importCancel'], 'knowledge.importJob', 'jobId', 'jobId'),
    ['importApply', { jobId: a }, { jobId: a }, [['knowledge.importJob', a]]],
    ['importResolve', { jobId: a, resolutions: [{ rowNo: 1, resolution: 'map', mapTargetId: c }] }, { jobId: b }, [['knowledge.importResolution', JSON.stringify([a, [c]])], ['knowledge.importJob', b]]],
    ['importPaste', {}, { jobId: a }, [['knowledge.importJob', a]]],
    ['linkTopView', { modelId: b, fromSoftwareId: c, layoutId, revision: revisionId }, { linkId: d, version: `${d}:1` },
      [['knowledge.model', b], ['knowledge.software', c], ['eqv.revision', revision], ['knowledge.topViewLink', d]]],
    ['unlinkTopView', { modelId: a, fromSoftwareId: b }, { linkId: c }, [['knowledge.model', a], ['knowledge.software', b]],
      { 'receipt.linkId': 'Tombstone of the removed pointer under the checked Model and start Software.' }],
    ['accessModeSet', { targetId: a }, { targetKind: 'model', targetId: a, mode: 'restricted' }, [],
      { 'input.targetId': 'Access management target metadata.', 'receipt.targetId': 'Same target ID available from the admin metadata read.' }],
    ['accessRuleAdd', { targetId: a, actorId: b }, { ruleId: c }, [],
      { 'input.targetId': 'Access management target metadata.', 'input.actorId': 'Access management grantee.', 'receipt.ruleId': 'Rule available from the admin metadata read.' }],
    ['accessRuleRevoke', { ruleId: a }, { ruleId: a }, [],
      { 'input.ruleId': 'Access management rule metadata.', 'receipt.ruleId': 'Revoked rule remains in the admin metadata read.' }],
    ['searchIndexRequeue', {}, {}, []],
  ],
  logLifecycle: [
    ['projectCreate', { modelId: a, softwareId: b }, { projectId: c }, [['knowledge.model', a], ['knowledge.software', b], ['lifecycle.project', c]]],
    ...same(['projectSetStage', 'projectReopen'], 'lifecycle.project'),
    ['projectUpdate', { id: a, softwareId: b }, {}, [['lifecycle.project', a], ['knowledge.software', b]]],
    ['roundOpen', { projectId: a }, { roundId: b }, [['lifecycle.project', a], ['lifecycle.round', b]]],
    ...same(['roundClose'], 'lifecycle.round'),
    ['roundEvidenceAttach', { roundId: a, attachmentIds: [b] }, { roundId: c }, [['lifecycle.round', a], ['lifecycle.round', c]], { 'input.attachmentIds[]': 'Consumed upload intake reference. The receipt returns the checked Round and count.' }],
    ['requestCreate', { roundId: a }, { requestId: b }, [['lifecycle.round', a], ['lifecycle.request', b]]],
    ...same(['requestCancel', 'requestRestore'], 'lifecycle.request', 'id', 'requestId'),
    ['queueSettingsUpdate', {}, {}, []],
    ['excerptAccessSet', { sourceOwner: a, actorId: b, allowed: true }, { allowed: true }, [],
      { 'input.sourceOwner': 'Administrative source owner key.', 'input.actorId': 'Administrative grantee.' }],
    ['excerptDelete', { scope: 'round', id: a }, {}, [['lifecycle.round', a]]],
    ['excerptDelete', { scope: 'attempt', id: a }, {}, [['lifecycle.attempt', a]]],
    ['gateDecide', { roundId: a }, { gateDecisionId: b, stage: 'registered', selfApproved: false, version: '2' }, [['lifecycle.round', a]],
      { 'receipt.gateDecisionId': 'Append-only Gate decision visible through its checked Round.' }],
    ['roundDiscussionComment', { roundId: a }, { id: b }, [['lifecycle.round', a]],
      { 'receipt.id': 'Append-only discussion comment visible through its checked Round.' }],
    ['validationIssueRegister', { projectId: a, firstRoundId: b }, { id: c }, [['lifecycle.project', a], ['lifecycle.round', b], ['lifecycle.issue', c]]],
    ['validationIssueComment', { issueId: a }, { id: b, issueId: a }, [['lifecycle.issue', a]],
      { 'receipt.id': 'Append-only comment visible through its checked issue.' }],
    ['validationIssueCorrect', { issueId: a }, { id: b, issueId: a }, [['lifecycle.issue', a]],
      { 'receipt.id': 'Append-only correction event visible through its checked issue.' }],
    ['validationIssueAttachFiles', { issueId: a, attachmentIds: [b] }, { id: a, issueId: a, count: 1 }, [['lifecycle.issue', a]],
      { 'input.attachmentIds[]': 'Consumed upload intake IDs. The receipt returns the checked issue and count.' }],
    ['validationIssueDeleteFile', { issueId: a, attachmentId: b }, { issueId: a, id: c }, [['lifecycle.issue', a]], { 'input.attachmentId': 'Removed file named by the caller.', 'receipt.id': 'Deletion event of the checked issue.' }],
    ['validationIssueLinkOccurrence', { issueId: a, roundId: b }, { id: c, issueId: a }, [['lifecycle.issue', a], ['lifecycle.round', b], ['lifecycle.occurrence', c]]],
    ['validationIssueLinkEvidence', { issueId: a, occurrenceId: b, attemptId: c }, { id: b, issueId: a, count: 1 }, [['lifecycle.issue', a], ['lifecycle.occurrence', b], ['lifecycle.attempt', c]]],
    ['validationIssueChangeState', { issueId: a, duplicateOfIssueId: b, occurrenceId: c }, { id: d, issueId: a, seq: 1, state: 'duplicate' },
      [['lifecycle.issue', a], ['lifecycle.occurrence', c], ['lifecycle.issue', b]],
      { 'receipt.id': 'Append-only transition visible through its checked issue.' }],
    ['projectMaterialAttach', { projectId: a, attachmentIds: [b] }, { attachmentIds: [c] },
      [['lifecycle.project', a], ['lifecycle.projectMaterials', JSON.stringify([a, b, c])]]],
    ['projectMaterialDelete', { projectId: a, attachmentId: b }, { attachmentId: b, eventId: c }, [['lifecycle.project', a]], {
      'input.attachmentId': 'Removed file named by the caller.',
      'receipt.attachmentId': 'Tombstone of the file removed from the checked project.',
      'receipt.eventId': 'Deletion event of the checked project.',
    }],
    ['itemDecide', { requestId: a, itemId: b }, {
      requestId: a, decisionId: c, itemId: b, verdictRevision: 'rev-1', decisionDigest: 'a'.repeat(64), decisionVersion: 1, recordedAt: '2026-01-01T00:00:00Z',
    }, [['lifecycle.request', a]], {
      'input.itemId': 'Opaque item key within the checked request.',
      'receipt.itemId': 'Opaque item key within the checked request.',
      'receipt.decisionId': 'Append-only decision visible through its checked request.',
    }],
    ['vfItemCreateIssue', { requestId: a, itemId: c }, { issueId: b }, [['lifecycle.vfIssueRequest', JSON.stringify([a, b])]], { 'input.itemId': 'Opaque snapshot item key within the checked request.' }],
    ['vfItemLinkIssue', { requestId: a, issueId: b, itemId: d }, { issueId: c }, [['lifecycle.vfIssueRequest', JSON.stringify([a, b, c])]], { 'input.itemId': 'Opaque snapshot item key within the checked request.' }],
    ['vfFollowupCreate', { requestId: a }, { requestId: c, followupId: b }, [['lifecycle.request', a], ['lifecycle.request', c], ['lifecycle.followup', b]]],
    ...same(['vfFollowupCancel'], 'lifecycle.followup', 'followupId', 'followupId'),
  ],
};

const uuid = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::[0-9]+)?$/i;

export function uuidFields(value: unknown, path: string): { path: string; id: string }[] {
  if (typeof value === 'string') {
    const id = uuid.exec(value)?.[1];
    return id ? [{ path, id }] : [];
  }
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(item => uuidFields(item, `${path}[]`));
  return Object.entries(value).flatMap(([key, item]) => uuidFields(item, `${path}.${key}`));
}

export function receiptUuidPaths(receipt: unknown): string[] {
  return [...new Set(uuidFields(receipt, 'receipt').map(({ path }) => path))].sort();
}

/** Check successful receipts from registered HTTP actions. A branch may omit optional UUID fields. */
export function expectReceiptInventory(prefix: string, name: string, answer: { outcome: string; data: unknown; version?: string | null }) {
  if (answer.outcome !== 'ok') return;
  const cases = samples[prefix]?.filter(([action]) => action === name) ?? [];
  expect(cases.length, `${prefix}.${name} receipt fixture`).toBeGreaterThan(0);
  const examplePaths = cases.flatMap(([, , receipt]) => receiptUuidPaths(receipt));
  for (const path of receiptUuidPaths(answer.data)) {
    expect(examplePaths, `${prefix}.${name} ${path}`).toContain(path);
  }
  const ids = uuidFields(answer.data, 'receipt').map(({ id }) => id);
  for (const { id } of uuidFields(answer.version, 'version')) {
    expect(ids, `${prefix}.${name} version refers to a classified receipt ID`).toContain(id);
  }
}
