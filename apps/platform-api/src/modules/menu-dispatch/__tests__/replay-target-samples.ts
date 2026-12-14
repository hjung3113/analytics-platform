import { isReceiptPathKey } from '../receipt-path-validation.js';

// Request and receipt projections exercise the extractors and every allowed top-level input key.
// They include optional and reserved fields as well as successful write shapes.
type Ref = readonly [kind: string, id: string];
type Sample = readonly [name: string, input: Record<string, unknown>, receipt: unknown, targets: readonly Ref[], nonTargets?: Readonly<Record<string, string>>];

const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(n => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string, string, string, string];
const same = (names: string[], kind: string, key = 'id', receiptKey?: string): Sample[] =>
  names.map(name => receiptKey
    ? [name, { [key]: a }, { [receiptKey]: b }, [[kind, a], [kind, b]]]
    : [name, { [key]: a }, {}, [[kind, a]]]);
const layoutId = 'a0000000-0000-4000-8000-000000000001';
const templateId = 'b0000000-0000-4000-8000-000000000002';
const revisionId = `sha256:${'a'.repeat(64)}`;
const revision = JSON.stringify([layoutId, revisionId]);
const suiteItems = [{ datasetId: b, datasetRevisionId: c, baselineId: d }];
const suiteTargets = [['datasets.dataset', b], ['datasets.revision', c], ['datasets.baseline', d]] as const;
const proposal = { ownerModelId: b, ownerSoftwareId: c, subjects: [{ modelId: d }] };
const note = 'Review sample';
const digest = 'a'.repeat(64);
const sampleSet = { files: [] };
const commentDocument = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: note }] }] };
const evidenceRef = { fileRef: 'sample.log', line: 1, fileSha256: digest };
const itemText = { typeCode: 'behavior_note', title: 'Sample item', observation: note, expected: note, analysisOpinion: note, improvement: note };
const datasetFields = { name: 'Sample dataset', purpose: note, modelIds: [f], scenarioTags: [] };
const datasetModelMetadata = { 'input.modelIds[]': 'Model tags stored on the Dataset or Candidate. The receipt returns only its own ID or version.' };
const proposalTargets = [['knowledge.model', b], ['knowledge.software', c], ['knowledge.model', d]] as const;

export const samples: Record<string, readonly Sample[]> = {
  eqv: [
    ['saveDraft', { document: { nodes: [], edges: [] }, layoutId }, { id: b, layoutId }, [['eqv.draft', layoutId], ['eqv.draftRow', b]]],
    ['publishRevision', { layoutId }, { id: b, layoutId }, [['eqv.draft', layoutId], ['eqv.revisionRow', b]]],
    ['promoteTemplate', { name: 'Sample template', layoutId, revision: revisionId, templateId }, { id: c, templateId }, [['eqv.revision', revision], ['eqv.template', templateId], ['eqv.templateRow', c]]],
    ['saveAliasRules', { level: 'model', equipmentId: 'EQ01', document: { rules: [] }, vendorId: a, modelId: b }, { id: c }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.equipment', 'EQ01'], ['eqv.alias_rules', c]]],
    ['saveTypeDictionary', { level: 'model', vendorId: b, modelId: c, document: { types: [] }, equipmentId: 'EQ01' }, { id: a }, [['knowledge.vendor', b], ['knowledge.model', c], ['eqv.equipment', 'EQ01'], ['eqv.type_dictionary', a]]],
    ['publishMapping', { windowHash: digest, effectiveFrom: '2026-01-01T00:00:00Z', expectedMappingHash: digest, layoutId, layoutRevision: revisionId, equipmentId: 'EQ01' }, { bindingId: b }, [['eqv.equipment', 'EQ01'], ['eqv.revision', revision], ['eqv.binding', b]]],
    ['importSampleWindow', { equipmentId: 'EQ01', uploadId: a }, { dataGeneration: b, timeDomain: c, occurrences: 1 }, [['eqv.equipment', 'EQ01']], {
      'input.uploadId': 'Consumed upload intake reference.',
    }],
    ...(['replaceSampleWindow', 'retireSampleWindow'] as const).map((name): Sample => [name, { equipmentId: 'EQ01', windowHash: digest }, { equipmentId: 'EQ01' }, [['eqv.equipment', 'EQ01']]]),
    ['registerEquipment', { label: 'Sample equipment', vendorId: a, modelId: b, equipmentId: 'EQ01' }, { equipmentId: 'EQ01' }, [['knowledge.vendor', a], ['knowledge.model', b], ['eqv.equipment', 'EQ01']]],
  ],
  improvement: [
    ['itemCreate', { problem: note, action: note, actionDate: '2026-01-01', questId: c, questTitle: 'Sample Quest', origin: null, targets: [], assigneeId: b }, { itemId: a }, [['improvement.item', a]], {
      'input.assigneeId': 'Workspace assignee metadata.',
      'input.questId': 'External Quest link metadata stored on the Item.',
    }],
    ['itemUpdate', { itemId: a, problem: note, action: note, actionDate: '2026-01-01', origin: null, targets: [] }, {}, [['improvement.item', a]]],
    ['itemSetStatus', { itemId: a, status: 'verified', action: note, actionDate: '2026-01-01', effect: { result: 'effective' }, reason: note }, {}, [['improvement.item', a]]],
    ['itemReopen', { itemId: a, reason: note }, {}, [['improvement.item', a]]],
    ['itemAssign', { itemId: a, assigneeId: b }, {}, [['improvement.item', a]], { 'input.assigneeId': 'Workspace assignee metadata.' }],
    ['itemLinkQuest', { questTitle: 'Sample Quest', itemId: a, questId: b }, {}, [['improvement.item', a]], { 'input.questId': 'Workspace Quest link metadata.' }],
  ],
  logDataset: [
    ['datasetCreate', { ...datasetFields, shareScope: 'private', synthetic: true }, { datasetId: a }, [['datasets.dataset', a]], datasetModelMetadata],
    ['datasetUpdate', { ...datasetFields, id: a, shareScope: 'private' }, {}, [['datasets.dataset', a]], datasetModelMetadata],
    ...same(['datasetArchive'], 'datasets.dataset'),
    ['revisionCreate', { sampleSet, inputMeta: { encoding: 'utf-8' }, note, datasetId: a }, { revisionId: b }, [['datasets.dataset', a], ['datasets.revision', b]]],
    ['candidateCreate', { origin: 'round_evidence', evidenceRefs: [evidenceRef], ...datasetFields, sampleSet, inputMeta: { encoding: 'utf-8' }, note, roundId: a }, { candidateId: b, version: '1' }, [['datasets.candidate', b]],
      { ...datasetModelMetadata, 'input.roundId': 'Optional provenance pointer accepted without resolving a Round.' }],
    ['candidateDecide', { decision: 'approve', reason: note, id: a }, { datasetId: b, revisionId: c }, [['datasets.candidate', a], ['datasets.dataset', b], ['datasets.revision', c]]],
    ['baselineDraftCreate', { fromAttemptId: c, datasetRevisionId: a }, { baselineId: b }, [['datasets.revision', a], ['datasets.baseline', b]], {
      'input.fromAttemptId': 'Reserved for a future baseline import. Write validation currently refuses it.',
    }],
    ['baselineUpdateDraft', { id: a, profilePin: null, expectedScope: [], expectations: [], parserGoldenRef: null }, {}, [['datasets.baseline', a]]],
    ['baselineApprove', { reason: note, id: a }, { version: '2', supersededBaselineId: b, selfApproved: false }, [['datasets.baseline', a], ['datasets.baseline', b]]],
    ['suiteCreate', { name: 'Regression suite', engineProfileRef: 'sample-profile', requiredPin: false, items: suiteItems }, { suiteId: a }, [...suiteTargets, ['datasets.suite', a]]],
    ['suiteUpdate', { name: 'Updated suite', engineProfileRef: 'sample-profile', requiredPin: false, id: a, items: suiteItems }, {}, [['datasets.suite', a], ...suiteTargets]],
    ['suiteRun', { suiteId: a, idempotencyKey: f }, {
      suiteRunId: b, replayed: false, itemCount: 1,
      items: [{ id: c, ordinal: 1, datasetId: d, datasetRevisionId: e, baselineId: f, requestId: a, baselineStale: false }],
    }, [['datasets.suite', a], ['datasets.runReceipt', b]], {
      'input.idempotencyKey': 'Suite retry key.',
    }],
    ['reviewLabelAdd', { ruleId: d, label: 'accepted_change', reason: note, suiteRunId: a, datasetRevisionId: b, ordinal: 1 }, { labelId: c, at: '2026-01-01T00:00:00Z' },
      [['datasets.reviewLabel', JSON.stringify([c, a, b, 1])]], {
        'input.ruleId': 'Rule selector inside the Suite Run pin and result. The receipt returns the label ID and time.',
      }],
  ],
  logExplorer: [
    ['investigationCreate', { title: 'Sample investigation', origin: 'round', sampleSet, roundId: a }, { id: b }, [['explorer.round', a], ['explorer.investigation', b]]],
    ['investigationUpdate', { id: a, title: 'Updated investigation', filters: {} }, {}, [['explorer.investigation', a]]],
    ...same(['investigationArchive'], 'explorer.investigation'),
    ...(['evidenceAdd', 'evidenceRemove'] as const).map((name): Sample =>
      [name, { id: a, ref: evidenceRef }, {}, [['explorer.investigation', a]]]),
    ['evidenceHandoff', { id: a, target: { kind: 'round', roundId: b }, refs: [evidenceRef] }, { targetKind: 'round', targetId: c }, [['explorer.investigation', a], ['explorer.round', b], ['explorer.round', c]]],
    ['evidenceHandoff', { id: a, add: evidenceRef, target: { kind: 'knowledgeDraft', draftId: b, owner: { modelId: c, softwareId: d } } }, { targetKind: 'knowledgeDraft', targetId: e }, [['explorer.investigation', a], ['knowledge.model', c], ['knowledge.software', d], ['explorer.draft', b], ['explorer.draft', e]]],
  ],
  logKnowledge: [
    ...['vendor', 'process', 'model', 'software'].flatMap((kind): Sample[] => {
      const parent = kind === 'model' ? { vendorId: b, processIds: [c] } : kind === 'software' ? { modelId: b } : {};
      const inputText = { ...(kind === 'software' ? { versionLabel: '1.0' } : { code: 'sample' }), name: 'Catalog entry' };
      const catalogText = { code: e, name: f };
      const parents: Ref[] = kind === 'model' ? [['knowledge.vendor', b], ['knowledge.process', c]] : kind === 'software' ? [['knowledge.model', b]] : [];
      return [
        [`${kind}Create`, { ...parent, ...inputText }, { id: a, ...catalogText }, [...parents, [`knowledge.${kind}`, a]]],
        [`${kind}Update`, { ...parent, ...inputText, id: a }, { id: d, ...catalogText }, [...parents, [`knowledge.${kind}`, a], [`knowledge.${kind}`, d]]],
        [`${kind}SetActive`, { id: a, active: false }, { id: b, ...catalogText }, [[`knowledge.${kind}`, a], [`knowledge.${kind}`, b]]],
      ];
    }),
    ['itemCreate', { ...proposal, ...itemText, evidence: [], relations: [] }, { id: a }, [...proposalTargets, ['knowledge.item', a]]],
    ['itemRevise', { ...itemText, evidence: [], relations: [], changeNote: note, id: a, subjects: [{ modelId: b }] }, { id: c }, [['knowledge.item', a], ['knowledge.model', b], ['knowledge.item', c]]],
    ['itemDerive', { ...itemText, sourceRevisionNo: 1, sourceItemId: a, ownerModelId: b, ownerSoftwareId: c }, { id: d }, [['knowledge.item', a], ['knowledge.model', b], ['knowledge.software', c], ['knowledge.item', d]]],
    ['itemAssess', { id: a, dimension: 'verification', newState: 'verified', rationale: note }, { id: b }, [['knowledge.item', a], ['knowledge.item', b]]],
    ['itemSetArchived', { id: a, archived: true }, { id: b }, [['knowledge.item', a], ['knowledge.item', b]]],
    ['itemComment', { bodyRichContent: commentDocument, correctsCommentId: c, references: [], id: a }, { commentId: b }, [['knowledge.item', a]], {
      'input.correctsCommentId': 'Append-only provenance within the checked Knowledge Item.',
    }],
    ['itemAttachFiles', { id: a, attachmentIds: [b] }, { id: c, count: 1 }, [['knowledge.item', a], ['knowledge.item', c]],
      { 'input.attachmentIds[]': 'Consumed file intake IDs. The receipt returns the checked Item and count.' }],
    ['itemDeleteFile', { reason: note, id: a, attachmentId: b }, { itemId: c, id: d }, [['knowledge.item', a], ['knowledge.item', c]], { 'input.attachmentId': 'Removed file named by the caller.' }],
    ['draftCreate', { proposalType: 'revise', validatorRef: 'sample-validator', targetItemId: a, proposal }, { id: e }, [['knowledge.item', a], ...proposalTargets, ['knowledge.draft', e]]],
    ['draftUpdate', { id: a, proposal }, { id: e }, [['knowledge.draft', a], ...proposalTargets, ['knowledge.draft', e]]],
    ...same(['draftSubmit'], 'knowledge.draft', 'id', 'id'),
    ['draftWithdraw', { id: a, reason: note }, { id: b }, [['knowledge.draft', a], ['knowledge.draft', b]]],
    ...(['draftReject', 'draftRequestChanges'] as const).map((name): Sample =>
      [name, { id: a, rationale: note }, { draftId: c, reviewId: b, status: name === 'draftReject' ? 'rejected' : 'changes_requested' },
        [['knowledge.draft', a], ['knowledge.draft', c]]]),
    ['draftApprove', { approvedDigest: digest, expectedItemVersion: '1', rationale: note, id: a }, { draftId: d, itemId: b, reviewId: c, itemNo: 1, revisionNo: 1 },
      [['knowledge.draft', a], ['knowledge.draft', d], ['knowledge.item', b]]],
    ['specDraftCreate', { sourceDocRef: 'spec.md', modelId: a }, { revisionId: b }, [['knowledge.model', a], ['knowledge.specRevision', b]]],
    ['specDraftSave', { revisionId: a, mode: 'replace', sourceDocRef: 'spec.md', modules: [], events: [], relations: [] },
      { revisionId: b }, [['knowledge.specRevision', a], ['knowledge.specRevision', b]]],
    ['specDraftSave', { revisionId: a, mode: 'append', text: note, format: 'paste' },
      { revisionId: b }, [['knowledge.specRevision', a], ['knowledge.specRevision', b]]],
    ...same(['specPublish'], 'knowledge.specRevision', 'revisionId', 'revisionId'),
    ['specReject', { revisionId: a, reason: note }, { revisionId: b }, [['knowledge.specRevision', a], ['knowledge.specRevision', b]]],
    ['specChangeAdd', { targetKind: 'module', target: { moduleKey: 'sample' }, changeKind: 'added', change: { summary: note }, note, evidenceRef, modelId: a, softwareId: b, endsBeforeSoftwareId: c }, { changeId: d }, [['knowledge.model', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', d]]],
    ['specChangeRetire', { changeId: a, replacement: { softwareId: b, endsBeforeSoftwareId: c } }, { changeId: e, replacementChangeId: d }, [['knowledge.specChange', a], ['knowledge.software', b], ['knowledge.software', c], ['knowledge.specChange', e], ['knowledge.specChange', d]]],
    ...same(['specChangeConfirm'], 'knowledge.specChange', 'changeId', 'changeId'),
    ['conceptPropose', { targetKind: 'module', target: { moduleKey: 'sample' }, canonicalLabel: 'Sample concept', description: note, relationKind: 'equivalent', modelId: a, conceptId: b, pairWith: { modelId: c } }, { conceptId: f, mappingId: d, pairMappingId: e }, [['knowledge.model', a], ['knowledge.concept', b], ['knowledge.model', c], ['knowledge.concept', f], ['knowledge.mapping', d], ['knowledge.mapping', e]]],
    ...same(['conceptConfirm'], 'knowledge.mapping', 'mappingId', 'mappingId'),
    ['conceptReject', { mappingId: a, reason: note }, { mappingId: b }, [['knowledge.mapping', a], ['knowledge.mapping', b]]],
    ['importMap', { jobId: a, mapping: {} }, { jobId: b }, [['knowledge.importJob', a], ['knowledge.importJob', b]]],
    ...same(['importValidate', 'importCancel'], 'knowledge.importJob', 'jobId', 'jobId'),
    ['importApply', { expectedPlanVersion: '1', jobId: a }, { jobId: a }, [['knowledge.importJob', a]]],
    ['importResolve', { jobId: a, resolutions: [{ rowNo: 1, resolution: 'map', mapTargetId: c }] }, { jobId: b }, [['knowledge.importResolution', JSON.stringify([a, [c]])], ['knowledge.importJob', b]]],
    ['importPaste', { text: 'name,code\nSample,S1', sourceName: 'sample.csv' }, { jobId: a }, [['knowledge.importJob', a]]],
    ['linkTopView', { modelId: b, fromSoftwareId: c, layoutId, revision: revisionId }, { linkId: d, version: `${d}:1` },
      [['knowledge.model', b], ['knowledge.software', c], ['eqv.revision', revision], ['knowledge.topViewLink', d]]],
    ['unlinkTopView', { modelId: a, fromSoftwareId: b }, { linkId: c }, [['knowledge.model', a], ['knowledge.software', b]]],
    ['accessModeSet', { targetKind: 'model', mode: 'restricted', targetId: a }, { targetKind: 'model', targetId: a, mode: 'restricted' }, [],
      { 'input.targetId': 'Access management target metadata.' }],
    ['accessRuleAdd', { targetId: a, targetKind: 'model', granteeId: b, effect: 'allow', validUntil: null }, { ruleId: c }, [],
      { 'input.targetId': 'Access management target metadata.', 'input.granteeId': 'Workspace grantee metadata for the Admin access rule.' }],
    ['accessRuleRevoke', { ruleId: a }, { ruleId: a }, [],
      { 'input.ruleId': 'Access management rule metadata.' }],
    ['searchIndexRequeue', {}, {}, []],
  ],
  logLifecycle: [
    ['projectCreate', { kind: 'new', ownerActorId: d, targetDate: '2026-01-01', modelId: a, softwareId: b }, { projectId: c }, [['knowledge.model', a], ['knowledge.software', b], ['lifecycle.project', c]], { 'input.ownerActorId': 'Workspace Actor assigned as Project owner.' }],
    ['projectCreate', { modelId: a, kind: 'new', ownerActorId: d, kickoff: { reason: 'Start' } }, { projectId: c, version: '2' }, [['knowledge.model', a], ['lifecycle.project', c]], { 'input.ownerActorId': 'Workspace Actor assigned as Project owner.' }],
    ['projectSetStage', { id: a, toStage: 'kickoff', reason: note }, {}, [['lifecycle.project', a]]],
    ['projectReopen', { id: a, reason: note }, {}, [['lifecycle.project', a]]],
    ['projectUpdate', { ownerActorId: c, targetDate: '2026-01-01', id: a, softwareId: b }, {}, [['lifecycle.project', a], ['knowledge.software', b]],
      { 'input.ownerActorId': 'Workspace Actor assigned as Project owner.' }],
    ['roundOpen', { sampleSet, logUploads: [], note, projectId: a, expectedStage: 'kickoff', expectedRoundSeq: 1 }, { roundId: b }, [['lifecycle.project', a], ['lifecycle.round', b]]],
    ['roundLogFileDelete', { attachmentId: a, reason: note }, { attachmentId: a, eventId: c }, [['lifecycle.roundLogArchive', a]]],
    ['roundLogFileDelete', { attachmentId: a, reason: note }, { attachmentId: b, eventId: c },
      [['lifecycle.roundLogArchive', a], ['lifecycle.roundLogArchive', b]]],
    ...same(['roundClose'], 'lifecycle.round'),
    ['roundResultSend', { roundId: a, recipient: note }, { roundId: b, eventId: c }, [['lifecycle.round', a], ['lifecycle.round', b]]],
    ['roundEvidenceAttach', { roundId: a, attachmentIds: [b] }, { roundId: c }, [['lifecycle.round', a], ['lifecycle.round', c]], { 'input.attachmentIds[]': 'Consumed upload intake reference. The receipt returns the checked Round and count.' }],
    ['requestCreate', { priority: 1, immediate: false, engineProfileRef: 'sample-profile', maxAttempts: 1, roundId: a }, { requestId: b }, [['lifecycle.round', a], ['lifecycle.request', b]]],
    ['requestCancel', { id: a, reason: note }, { requestId: b }, [['lifecycle.request', a], ['lifecycle.request', b]]],
    ...same(['requestRestore'], 'lifecycle.request', 'id', 'requestId'),
    ['queueSettingsUpdate', {
      runWindow: {}, leaseSeconds: 60, immediateLimit: 1, excerptRetentionDays: 30, opinionScale: [], engineProfiles: [], defaultEngineProfile: 'sample-profile',
    }, {}, []],
    ['excerptAccessSet', { sourceOwner: a, actorId: b, allowed: true }, { allowed: true }, [],
      { 'input.sourceOwner': 'Administrative source owner key.', 'input.actorId': 'Administrative grantee.' }],
    ['excerptDelete', { scope: 'round', id: a, reason: note }, {}, [['lifecycle.round', a]]],
    ['excerptDelete', { scope: 'attempt', id: a }, {}, [['lifecycle.attempt', a]]],
    ['gateDecide', { roundId: a, targetStage: 'kickoff', decision: 'exception', reason: note, exception: { riskAcceptedBy: e, scope: note } },
      { gateDecisionId: b, stage: 'kickoff', selfApproved: false, version: '2' }, [['lifecycle.round', a]], {
        'input.exception.riskAcceptedBy': 'Workspace Actor attested on the checked Round’s Gate decision.',
      }],
    ['roundDiscussionComment', { body: note, correctsCommentId: c, roundId: a }, { id: b }, [['lifecycle.round', a]], {
      'input.correctsCommentId': 'Append-only provenance within the checked Round discussion.',
    }],
    ['validationIssueRegister', { title: 'Sample issue', body: note, expected: note, actual: note, repro: note, projectId: a, firstRoundId: b }, { id: c }, [['lifecycle.project', a], ['lifecycle.round', b], ['lifecycle.issue', c]]],
    ['validationIssueComment', { body: note, correctsCommentId: c, references: [], issueId: a }, { id: b, issueId: a }, [['lifecycle.issue', a]], {
      'input.correctsCommentId': 'Append-only provenance within the checked Validation Issue.',
    }],
    ['validationIssueComment', { bodyRichContent: commentDocument, issueId: a }, { id: b, issueId: a }, [['lifecycle.issue', a]]],
    ['validationIssueCorrect', { field: 'title', body: note, correctsEventId: c, issueId: a }, { id: b, issueId: a }, [['lifecycle.issue', a]], {
      'input.correctsEventId': 'Append-only provenance for a field on the checked Validation Issue.',
    }],
    ['validationIssueAttachFiles', { issueId: a, attachmentIds: [b] }, { id: a, issueId: a, count: 1 }, [['lifecycle.issue', a]],
      { 'input.attachmentIds[]': 'Consumed upload intake IDs. The receipt returns the checked issue and count.' }],
    ['validationIssueDeleteFile', { reason: note, issueId: a, attachmentId: b }, { issueId: a, id: c }, [['lifecycle.issue', a]], { 'input.attachmentId': 'Removed file named by the caller.' }],
    ['validationIssueLinkOccurrence', { attemptId: d, ruleResultId: e, issueId: a, roundId: b }, { id: c, issueId: a }, [['lifecycle.issue', a], ['lifecycle.round', b], ['lifecycle.attempt', d], ['lifecycle.occurrence', c]], {
      'input.ruleResultId': 'Result selector within the checked Attempt. The receipt returns the Occurrence and Issue IDs.',
    }],
    ['validationIssueLinkEvidence', { refs: [evidenceRef], issueId: a, occurrenceId: b, attemptId: c }, { id: b, issueId: a, count: 1 }, [['lifecycle.issue', a], ['lifecycle.occurrence', b], ['lifecycle.attempt', c]]],
    ['validationIssueChangeState', { toState: 'duplicate', reason: note, assigneeActorId: e, basisCommentId: f, issueId: a, duplicateOfIssueId: b, occurrenceId: c }, { id: d, issueId: a, seq: 1, state: 'duplicate' },
      [['lifecycle.issue', a], ['lifecycle.occurrence', c], ['lifecycle.issue', b]], {
        'input.assigneeActorId': 'Workspace assignee metadata for the Issue transition.',
        'input.basisCommentId': 'Append-only provenance within the checked Validation Issue.',
      }],
    ['projectMaterialAttach', { projectId: a, attachmentIds: [b] }, { attachmentIds: [c] },
      [['lifecycle.project', a], ['lifecycle.projectMaterials', JSON.stringify([a, b, c])]]],
    ['projectMaterialDelete', { reason: note, projectId: a, attachmentId: b }, { attachmentId: b, eventId: c }, [['lifecycle.project', a]], {
      'input.attachmentId': 'Removed file named by the caller.',
    }],
    ['itemDecide', { verdictRevision: d, snapshotDigest: digest, claimDigest: digest, membershipDigest: digest,
      evidenceDigest: digest, ruleDigest: digest, expectedVersion: 1, choice: 'confirm', reason: note, classification: 'defect', requestId: a, itemId: b }, {
      requestId: a, decisionId: c, itemId: b, verdictRevision: d, decisionDigest: 'a'.repeat(64), decisionVersion: 1, recordedAt: '2026-01-01T00:00:00Z',
    }, [['lifecycle.request', a]], {
      'input.itemId': 'Opaque item key within the checked request.',
      'input.verdictRevision': 'Opaque VF producer revision within the checked request.',
    }],
    ['vfItemCreateIssue', { title: 'Sample issue', body: note, requestId: a, itemId: c }, { issueId: b }, [['lifecycle.vfIssueRequest', JSON.stringify([a, b])]], { 'input.itemId': 'Opaque snapshot item key within the checked request.' }],
    ['vfItemLinkIssue', { requestId: a, issueId: b, itemId: d }, { issueId: c }, [['lifecycle.vfIssueRequest', JSON.stringify([a, b, c])]], { 'input.itemId': 'Opaque snapshot item key within the checked request.' }],
    ['vfFollowupCreate', { verdictRevision: d, kind: 'apply', decisionSetDigest: digest, requestId: a }, { requestId: c, followupId: b, verdictRevision: d },
      [['lifecycle.request', a], ['lifecycle.request', c], ['lifecycle.followup', b]], {
        'input.verdictRevision': 'Opaque VF producer revision within the checked request.',
      }],
    ['vfFollowupCancel', { followupId: a, reason: note }, { followupId: b }, [['lifecycle.followup', a], ['lifecycle.followup', b]]],
  ],
};

const uuid = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::[0-9]+)?$/i;

function stringFields(
  value: unknown,
  path: string,
  keys: readonly (string | number)[] = [],
): { path: string; value: string; keys: readonly (string | number)[] }[] {
  if (typeof value === 'string') return [{ path, value, keys }];
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap((item, index) => stringFields(item, `${path}[]`, [...keys, index]));
  return Object.entries(value).flatMap(([key, item]) => {
    if (!isReceiptPathKey(key)) throw new Error(`invalid fixture key ${path}[${JSON.stringify(key)}]`);
    return stringFields(item, `${path}.${key}`, [...keys, key]);
  });
}

export function uuidFields(value: unknown, path: string) {
  return stringFields(value, path).flatMap(field => {
    const id = uuid.exec(field.value)?.[1];
    return id ? [{ ...field, id }] : [];
  });
}
