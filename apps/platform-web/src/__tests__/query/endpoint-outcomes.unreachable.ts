// Registered reads that the survey cannot reach from its seeded URLs alone.
export const unreachableEndpointGroups = [
  {
    reason: 'Export actions start on demand.',
    ids: ['analytics.cycle.export', 'configuration.export', 'equipment.master.export', 'hwTime.exportRows', 'metrics.catalog.export'],
  },
  {
    reason: 'Configuration needs row selection or a detail, history, navigation or lent-panel interaction.',
    ids: ['configuration.detail', 'configuration.history', 'configuration.lending', 'configuration.tree-navigation'],
  },
  {
    reason: 'EQV needs a selected layout revision, template or mapping version beyond the default address.',
    ids: ['eqv.layoutRevision', 'eqv.mappingVersions', 'eqv.template'],
  },
  {
    reason: 'Improvement Items needs a linked Quest or the Quest picker/search interaction.',
    ids: ['improvement.quest', 'improvement.questSearch'],
  },
  {
    reason: 'Log Dataset needs baseline selection or rerun-comparison state.',
    ids: ['logDataset.baselineDetail', 'logDataset.baselines', 'logDataset.rerunDiff'],
  },
  {
    reason: 'Log Explorer needs active file/window/parse state or its handoff workflow.',
    ids: ['logExplorer.handoffCheck', 'logExplorer.handoffRoundModel', 'logExplorer.handoffDrafts', 'logExplorer.handoffModels', 'logExplorer.handoffSoftware',
      'logExplorer.parsed', 'logExplorer.periods', 'logExplorer.window'],
  },
  {
    reason: 'Log Knowledge needs a selected import, draft, subject or Top View revision, or live input for search suggestions.',
    ids: ['logKnowledge.importDetail', 'logKnowledge.searchSuggest', 'logKnowledge.specDraft',
      'logKnowledge.specSubjectItems', 'logKnowledge.topViewRevisionOptions'],
  },
  {
    reason: 'Attachment previews open after selecting a linked file in an Item or validation issue detail.',
    ids: ['logKnowledge.itemAttachmentPreview', 'logLifecycle.issueAttachmentPreview'],
  },
  {
    reason: 'Log Lifecycle needs selected evidence, diagnostics, project/round subviews or a validation issue.',
    ids: ['logLifecycle.evidenceStates', 'logLifecycle.excerpt',
      'logLifecycle.hierarchy', 'logLifecycle.projectEvents', 'logLifecycle.roundDiscussion', 'logLifecycle.roundEvidence',
      'logLifecycle.validationIssueActivity', 'logLifecycle.validationIssueDetail'],
  },
  {
    reason: 'Round log entry preview is a server capability. The Round screen does not request it yet.',
    ids: ['logLifecycle.roundLogEntryPreview'],
  },
  {
    reason: 'The workspace reads project materials and received Round log rows inside roundWorkspace. Server conformance covers the standalone reads.',
    ids: ['logLifecycle.projectMaterials', 'logLifecycle.roundLogFiles'],
  },
  {
    reason: 'The workspace and registration wizard inspect staged archives after interactive upload or draft restoration. The default survey walk does neither.',
    ids: ['logLifecycle.roundLogInspect'],
  },
  {
    reason: 'Request registration reads Rounds after a project is picked, and opening a readable issue detail also reads Rounds. The default survey walk skips both interactions.',
    ids: ['logLifecycle.rounds'],
  },
  {
    reason: 'Log Rules needs coverage, an option picker, or a selected rule set.',
    ids: ['logRules.coverage', 'logRules.coverageSummary', 'logRules.modelOptions', 'logRules.ruleSetDetail', 'logRules.softwareOptions'],
  },
  {
    reason: 'MCC wafer reads have no screen yet: the comparison panel of #4922 asks for them after a bar is chosen.',
    ids: ['mcc.lotVisits', 'mcc.visitMotions', 'mcc.waferLinks', 'mcc.waferVisits'],
  },
] as const;
