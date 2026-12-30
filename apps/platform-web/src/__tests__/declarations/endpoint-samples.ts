export const SAMPLE_EQUIPMENT = 'PHOTO0103';
export const SAMPLE_PAGE = { page: 0, pageSize: 10, sorting: [] };
export const SAMPLE_CONTEXT = { scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' };
const EXPLORER_SET = { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-b', order: 1, sha256: 'b'.repeat(64) }] };
// Synthetic window and mapping hashes used by the onboarding reads.
const ONBOARDING_G1 = 'b7bb75167427dc1dc7520dca02cf0bcf71f1d44a982af77740bd535216b34be6';
const ONBOARDING_MAPPING = 'sha256:5e0fd08da9fba5446f073fce9011044c5c185e1dcc5c24a8e9495fc6749b6e4e';
const slowFilter = { tail: 'p95', granularity: 'hour', bucket: null, bin: null };
const MCC_CONTEXT = { from: SAMPLE_CONTEXT.from, to: '2026-09-25T09:30:00', selection: [SAMPLE_EQUIPMENT] };
/** One request per endpoint that the granted actor (engineer at MEM) runs successfully. Endpoints with no params default to `{}`. */
export const ENDPOINT_PARAMS: Record<string, Record<string, unknown>> = {
  // Version published by the synthetic summary for this equipment and 30-minute sample.
  'mcc.bars': { from: MCC_CONTEXT.from, to: MCC_CONTEXT.to, version: 'v2-eb9e5d60' },
  'mcc.waferLinks': { from: MCC_CONTEXT.from, to: MCC_CONTEXT.to, version: 'v2-eb9e5d60' },
  'mcc.lotVisits': { visitId: 'PHOTO0103:LL1:S663084:W0' },
  'mcc.visitMotions': { visitIds: ['PHOTO0103:LL1:S663084:W0'] },
  // Configuration reads: Context-resolved equipment (roomNames: ['PHOTO']), including an export below its declared cap.
  'configuration.history': { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'PHOTO0105'] },
  'configuration.lending': { itemId: 'cfg-000000' },
  'configuration.pivot': { mode: 'all', status: 'all', q: 'Auxiliary Chamber', asOf: 'latest', levels: ['module', 'category', 'item', 'filename'], filters: [] },
  'configuration.tree': { mode: 'all', status: 'all', q: 'Auxiliary Chamber', asOf: 'latest', levels: ['module', 'category', 'item', 'filename'], expanded: [], offset: 0, limit: 80, filters: [] },
  'configuration.tree-navigation': { mode: 'all', status: 'all', q: '', asOf: 'latest', levels: ['module'], expanded: [], offset: 0, limit: 80, filters: [], focus: null, direction: 'next' },
  'configuration.detail': { mode: 'all', status: 'all', q: '', asOf: 'latest', levels: ['module'], expanded: [], offset: 0, limit: 80, filters: [], focus: 'cfg-000000' },
  'configuration.export': { mode: 'all', status: 'all', q: 'Auxiliary Chamber', asOf: 'latest', levels: ['module'], expanded: [], offset: 0, limit: 80, filters: [] },
  'logExplorer.investigations': { status: 'open', page: 0, pageSize: 50 },
  'logExplorer.investigationDetail': { investigationId: '14730000-0000-4000-8000-000000000001' },
  'logExplorer.records': { sampleSet: EXPLORER_SET, query: {}, cursor: null, limit: 50 },
  'logExplorer.periods': { sampleSet: EXPLORER_SET, query: {}, cursor: null, limit: 50 },
  'logExplorer.window': { sourceOwner: 'synthetic-ok', fileRef: 'source-b', line: 1, before: 3, after: 3 },
  'logExplorer.handoffCheck': { investigationId: '14730000-0000-4000-8000-000000000008' },
  'logExplorer.handoffRoundModel': { investigationId: '14730000-0000-4000-8000-000000000007' },
  'logExplorer.handoffModels': { q: null, page: 0, pageSize: 20 },
  'logExplorer.handoffSoftware': { modelId: '14740000-0000-4000-8000-000000000010' },
  'logExplorer.parsed': { sourceOwner: 'synthetic-ok', fileRef: 'source-b', line: 1 },
  'analytics.chartCatalog': { kind: 'line' },
  'clas.operationTime': { eqp: '' },
  'hwTime.levelRows': { drillModule: 'PM1' },
  'waferRuns.modules': { drillEquipment: 'PHOTO0103' },
  'hwTime.trend': { rowIds: ['EQ001.H1'] },
  'hwTime.tableRows': { drillModule: 'PM1', drillMotion: 'Chuck', ...SAMPLE_PAGE },
  'hwTime.exportRows': { drillModule: 'PM1', drillMotion: 'Chuck', ids: null, sorting: [] },
  'hwTime.matrix': { moduleType: 'PM' },
  'hwTime.motionStats': { moduleType: 'PM', drillModule: 'PM1' },
  'hwTime.runs': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
  'hwTime.motionDays': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
  'hwTime.runRows': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump', ...SAMPLE_PAGE },
  'hwTime.distribution': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
  'hwTime.equipmentDays': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
  'hwTime.boundHistory': { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
  'analytics.productivity.trend': { kpi: 'occupancy', granularity: 'hour' },
  'analytics.productivity.breakdown': { axis: 'room' },
  'analytics.productivity.drill': { level: 'stgroup', room: 'PHOTO', stgroup: '' },
  'analytics.cycle.trend': { granularity: 'hour' },
  'analytics.cycle.dist': { tableEquipment: [SAMPLE_EQUIPMENT] },
  'analytics.cycle.slow': { ...slowFilter, ...SAMPLE_PAGE },
  'analytics.cycle.export': { ...slowFilter, ids: null, sorting: [] },
  'equipment.master.page': { q: '', ...SAMPLE_PAGE },
  'equipment.master.export': { q: '', ids: null, sorting: [] },
  'home.notices': { targetScopeId: 'MEM' },
  'metrics.pair': { viewedId: null, pageVersion: null },
  'metrics.catalog.list': { lang: 'ko' },
  'metrics.catalog.export': { q: null, lang: 'ko', ids: null, sorting: [] },
  'metrics.catalog.page': { q: null, lang: 'ko', ...SAMPLE_PAGE },
  'metrics.definition': { metricId: 'cycle_time', version: '4' },
  'metrics.usage': { metricId: 'cycle_time', version: '4' },
  'logLifecycle.models': { q: null, ...SAMPLE_PAGE },
  'logLifecycle.roundLogEntryPreview': { roundId: '14470000-0000-4000-8000-000000000201', fileRef: '14470000-0000-4000-8000-000000000102#received.gz', line: 1, limit: 1 },
  'logLifecycle.roundLogFiles': { roundId: '14470000-0000-4000-8000-000000000102' },
  'logLifecycle.roundLogInspect': { attachmentIds: ['14470000-0000-4000-8000-000000000102'] },
  'logLifecycle.projectMaterials': { projectId: '14470000-0000-4000-8000-000000000101' },
  'logLifecycle.roundWorkspace': { projectId: '14470000-0000-4000-8000-000000000101' },
  'logLifecycle.projectDetail': { projectId: '14470000-0000-4000-8000-000000000101' },
  'logLifecycle.projectEvents': { projectId: '14470000-0000-4000-8000-000000000101', page: 0, pageSize: 25 },
  'logLifecycle.rounds': { projectId: '14470000-0000-4000-8000-000000000101' },
  'logLifecycle.roundDetail': { roundId: '14470000-0000-4000-8000-000000000201' },
  'logLifecycle.vfReviewItems': { roundId: '14470000-0000-4000-8000-000000000201', requestId: '14470000-0000-4000-8000-000000000301', attemptId: '14470000-0000-4000-8000-000000000401' },
  'logLifecycle.vfDefects': {},
  'logLifecycle.vfMyQueue': {},
  'logLifecycle.roundEvidence': { roundId: '14470000-0000-4000-8000-000000000201' },
  'logLifecycle.requests': { page: 0, pageSize: 25 },
  'logLifecycle.requestDetail': { requestId: '14470000-0000-4000-8000-000000000301' },
  'logLifecycle.opinions': { attemptId: '14470000-0000-4000-8000-000001778401', unlinked: true, page: 0, pageSize: 25 },
  'logLifecycle.ruleResults': { attemptId: '14470000-0000-4000-8000-000000000401', page: 0, pageSize: 25 },
  'logLifecycle.hierarchy': { op: 'children', parentId: null, limit: 50 },
  'logLifecycle.validationIssues': {},
  'logLifecycle.validationIssueDetail': { issueId: '14470000-0000-4000-8000-000000000501' },
  'logLifecycle.validationIssueActivity': { issueId: '14470000-0000-4000-8000-000000000501' },
  'logLifecycle.roundDiscussion': { roundId: '14470000-0000-4000-8000-000000000501' },
  'logLifecycle.diagnostics': { attemptId: '14470000-0000-4000-8000-000000000401', page: 0, pageSize: 25 },
  'logLifecycle.diagnosticItem': { attemptId: '14470000-0000-4000-8000-000000000401', producer: 'synthetic', itemKey: 'diagnostic:item' },
  'logLifecycle.evidenceStates': { ruleResultId: '14470000-0000-4000-8000-000000000501' },
  'logLifecycle.excerpt': { ruleResultId: '14470000-0000-4000-8000-000000000501', evidenceIndex: 0 },
  // Log knowledge catalog reads (#1194 r): the table's page + `filters` shape, no filter = every row.
  // Read-only validation catalog / coverage (#1495), synthetic fixture stable ids.
  'logDataset.datasets': { ...SAMPLE_PAGE },
  'logDataset.datasetDetail': { datasetId: '14810000-0000-4000-8000-000000000001' },
  'logDataset.baselines': { datasetRevisionId: '14810000-0000-4000-8000-000000000101' },
  'logDataset.baselineDetail': { baselineId: '14810000-0000-4000-8000-000000000201' },
  'logDataset.suites': { datasetId: '14810000-0000-4000-8000-000000000001', ...SAMPLE_PAGE },
  'logDataset.suiteDetail': { suiteId: '14810000-0000-4000-8000-000000000301' },
  'logDataset.suiteRuns': { suiteId: '14810000-0000-4000-8000-000000000301', page: 0, pageSize: 25 },
  'logDataset.comparison': { suiteRunId: '14810000-0000-4000-8000-000000000401', ...SAMPLE_PAGE },
  'logDataset.rerunDiff': { fromRunId: '14810000-0000-4000-8000-000000000401', toRunId: '14810000-0000-4000-8000-000000000402' },
  'logRules.ruleSets': { q: null, ...SAMPLE_PAGE },
  'logRules.ruleSetDetail': { ruleSetKey: 'core' },
  'logRules.rules': { q: null, targetQ: null, ...SAMPLE_PAGE },
  'logRules.ruleDetail': { ruleSetKey: 'core', ruleKey: 'R-002' },
  'logRules.coverage': { modelId: '00000003-0000-4000-8000-000000000008', page: 0, pageSize: 50 },
  'logRules.coverageSummary': { modelIds: ['00000003-0000-4000-8000-000000000008'] },
  'logRules.modelOptions': { q: null, page: 0, pageSize: 20 },
  'logRules.softwareOptions': { modelId: '00000003-0000-4000-8000-000000000008' },
  'logKnowledge.vendors': { q: null, ...SAMPLE_PAGE },
  'logKnowledge.processes': { q: null, ...SAMPLE_PAGE },
  'logKnowledge.models': { q: null, ...SAMPLE_PAGE },
  'logKnowledge.softwareVersions': { q: null, ...SAMPLE_PAGE },
  // #1197 s1: the model reads; `modelProfile` takes a seed model id (store.ts sequence 8 = A-100, see `seedId` below).
  'logKnowledge.exploreModels': { q: null, ...SAMPLE_PAGE },
  'logKnowledge.modelProfile': { modelId: '00000003-0000-4000-8000-000000000008' },
  // #1656: the Top View pointer reads; Alpha 100 has the mock's default link.
  'logKnowledge.modelTopView': { modelId: '00000003-0000-4000-8000-000000000008' },
  // Knowledge item reads (#1197 s2): the mock seed's first item (uuid by sequence, `src/mock/items.ts`).
  'logKnowledge.items': { q: null, ...SAMPLE_PAGE },
  'logKnowledge.search': { q: 'STEP_PROCESS', limit: 10 },
  'logKnowledge.searchSuggest': { q: 'STEP' },
  'logKnowledge.itemDetail': { itemId: '00000005-0000-4000-8000-000000000001' },
  'logKnowledge.itemActivity': { itemId: '00000005-0000-4000-8000-000000000001' },
  'logKnowledge.modelSpec': { modelId: '00000003-0000-4000-8000-000000000008' },
  'logKnowledge.specCoverage': { modelId: '00000003-0000-4000-8000-000000000008' },
  'logKnowledge.modelSpecRevisions': { modelId: '00000003-0000-4000-8000-000000000008', page: 0, pageSize: 10 },
  'logKnowledge.specChanges': { modelId: '00000003-0000-4000-8000-000000000008', status: 'all', page: 0, pageSize: 10 },
  // #1196 e/f: concept mappings and suggestions of the seed model pair (A-100 / B-10), and the items about one Event of A-100.
  'logKnowledge.conceptMappings': { modelId: '00000003-0000-4000-8000-000000000008', page: 0, pageSize: 10 },
  'logKnowledge.conceptSuggestions': { modelId: '00000003-0000-4000-8000-000000000008', page: 0, pageSize: 10 },
  'logKnowledge.specSubjectItems': { modelId: '00000003-0000-4000-8000-000000000008', targetKey: 'CHAMBER/START', page: 0, pageSize: 10 },
  // Improvement reads (#1328 d): the table's page shape; detail and events take a seed item id (`mock/index.ts` `itemId`, sequence 1-5). Events declare no `sorting` paramKey.
  'improvement.items': { q: null, ...SAMPLE_PAGE },
  'improvement.itemDetail': { itemId: '13280000-0000-4000-8000-000000000001' },
  'improvement.itemEvents': { itemId: '13280000-0000-4000-8000-000000000001', page: 0, pageSize: 10 },
  // BRAVO Quest reads (#1641): `Q-1` is a mock Quest; the search takes a page and a size only.
  'improvement.quest': { id: 'Q-1' },
  'improvement.questSearch': { page: 0, pageSize: 10 },
  // EV (#801): the synthetic fixture's equipment; `continuationToken` stays omitted (first page).
  'eqv.topview-context': { equipmentId: 'eqsynth01' },
  'eqv.topview-events': { equipmentId: 'eqsynth01' },
  // 설비 온보딩 reads (#1658): the mock's synthetic equipment, its seeded window and latest Mapping Version.
  'eqv.aliasRules': { level: 'model', vendorId: 'synth-maker', modelId: 'synth-model' },
  'eqv.typeDictionary': { level: 'model', vendorId: 'synth-maker', modelId: 'synth-model' },
  'eqv.equipmentScopes': { equipmentId: 'eqsynth01' },
  'eqv.mappingVersions': { equipmentId: 'eqsynth01' },
  'eqv.mappingVersion': { equipmentId: 'eqsynth01', hash: ONBOARDING_MAPPING },
  'eqv.bindings': { equipmentId: 'eqsynth01' },
  'eqv.baselineInventory': { equipmentId: 'eqsynth01', mappingHash: ONBOARDING_MAPPING },
  'eqv.sampleWindows': { equipmentId: 'eqsynth01' },
  'eqv.observedInventory': { equipmentId: 'eqsynth01', windowHash: ONBOARDING_G1 },
};
/** The EV specs declare `limits.maxHours: 8`, so their cases run in the fixture's 30-minute window, not the harness's 24 h (naive seconds, as the URL carries them). */
const EQV_CONTEXT = { from: '2026-01-01T10:00:00', to: '2026-01-01T10:30:00' };

export function sampleContext(endpoint: string) {
  if (endpoint.startsWith('mcc.')) return MCC_CONTEXT;
  if (endpoint.startsWith('hwTime.') || endpoint.startsWith('configuration.') || endpoint.startsWith('analytics.cycle.')) return { roomNames: ['PHOTO'] };
  if (endpoint.startsWith('eqv.topview-')) return EQV_CONTEXT;
  return undefined;
}

export function occurrenceParams(anchor: string) {
  return { equipmentId: SAMPLE_EQUIPMENT, entityType: 'job', anchor, metricVersion: '3' };
}
