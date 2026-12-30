import { calendarPeriod, emptyGlobal, isAnswered, isRecord, missingRequiredContext, projectContext, shift, type AnyEndpointSpec, type ApiResponse, type ColumnarRows, type GlobalContext, type PlatformAdapter } from '@ap/contracts';
import { testAdapter } from '@ap/kernel/testing';
import { describe, expect, it, vi } from 'vitest';
import { createMockAdapter, EQUIPMENT, getRole, jobsForEquipmentDay, setRole, type RoleId } from '@ap/mock-server';
import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { ENDPOINT_PARAMS, occurrenceParams, sampleContext, SAMPLE_CONTEXT, SAMPLE_EQUIPMENT, SAMPLE_PAGE as page } from './endpoint-samples';
import { registry } from '../../menus';

type Sample = { spec: AnyEndpointSpec; params: Record<string, unknown>; context?: Partial<GlobalContext> };
type Reference = [path: string, id: string];
type ReferenceFields = { ids?: readonly string[]; keys?: readonly string[]; rowIds?: readonly string[] };

// Nonstandard equipment fields are declared by response shape so chart and configuration IDs
// that name items, buckets or lanes never get mistaken for equipment.
const RESPONSE_FIELDS: Record<string, ReferenceFields> = {
  'configuration.history': { ids: ['series[].equipment'] },
  'configuration.pivot': { ids: ['rows[].id'] }, // Pivot rows correspond to equipment. Their values are keyed by item.
  'configuration.tree': { ids: ['sameColumns[]'], keys: ['nodes[].item.values'] },
  'configuration.detail': { keys: ['values'] },
  'configuration.export': { keys: ['[].values'] },
  'analytics.chartCatalog': { ids: ['heatmap.yLabels[]', 'heatmap.cells[].y', 'donut[].id', 'scatter[].id', 'boxPlot[].id', 'pareto[].id'] },
  'hwTime.trend': { rowIds: ['rows[].id'] }, // A row id is the equipment id with an optional sub-item suffix.
};

// These response contracts expose aggregates or other entities without equipment IDs.
const NO_EQUIPMENT_IDS = new Set([
  'mcc.summary', 'mcc.bars', 'mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions',
  'equipment.master.makers',
  'analytics.productivity.kpis', 'analytics.productivity.trend', 'analytics.productivity.breakdown',
  'analytics.cycle.kpi', 'analytics.cycle.trend', 'analytics.cycle.dist',
  'hwTime.hierarchy', 'hwTime.motionStats', 'hwTime.distribution', 'hwTime.boundHistory',
  'configuration.lending', 'configuration.tree-navigation',
]);

function* equipmentReferences(value: unknown, fields: ReferenceFields, path: string, shape = ''): Generator<Reference> {
  if (typeof value === 'string') {
    if (fields.ids?.includes(shape)) yield [path, value];
    if (fields.rowIds?.includes(shape)) yield [path, value.split('.')[0]!];
  }
  if (Array.isArray(value)) {
    for (const [index, row] of value.entries()) yield* equipmentReferences(row, fields, `${path}[${index}]`, `${shape}[]`);
  } else if (isRecord(value)) {
    if (fields.keys?.includes(shape)) {
      for (const id of Object.keys(value)) yield [`${path}[${JSON.stringify(id)}]`, id];
    }
    if (value.type === 'equipment' && typeof value.id === 'string') yield [`${path}.id`, value.id];
    for (const [key, child] of Object.entries(value)) {
      const field = `${path}.${key}`;
      if (key === 'equipmentId' && typeof child === 'string') yield [field, child];
      if ((key === 'equipmentIds' || key === 'equipment') && Array.isArray(child)) {
        for (const [index, item] of child.entries()) {
          if (typeof item === 'string') yield [`${field}[${index}]`, item];
        }
      }
      yield* equipmentReferences(child, fields, field, shape ? `${shape}.${key}` : key);
    }
  }
}

async function scanMockScope(
  samples: readonly Sample[],
  adapter: PlatformAdapter,
  master: ReadonlySet<string>,
  applied: Partial<GlobalContext>,
) {
  const violations = new Set<string>();
  const outcomes = new Map<string, number>();
  const sampleOutcomes = new Map<string, number>();
  const anchor = adapter.defaultRangeTo();
  if (anchor === null) throw new Error('Mock adapter must supply a default period anchor');
  const scopeId = adapter.session().scopes[0]?.id;
  if (!scopeId) throw new Error('Mock session must have a default Scope');
  let endpoints = 0;
  let menusWithResponses = 0;
  let scopeFree = 0;
  let scopedSamples = 0;
  let endpointsWithIds = 0;
  let references = 0;
  for (const menu of registry.menus) {
    const owned = samples.filter(({ spec }) => spec.menuId === menu.id);
    if (owned.length) menusWithResponses += 1;
    const period = menu.defaultPeriodHours === undefined ? calendarPeriod(anchor, 'yesterday')
      : { from: shift(anchor, -menu.defaultPeriodHours), to: anchor };
    const global = { ...emptyGlobal, ...period, scopeId };
    for (const { spec, params, context } of owned) {
      endpoints += 1;
      // Scope-free reads can expose independent catalogs (for example the EQV fleet).
      if (!spec.requiresScope) {
        scopeFree += 1;
        continue;
      }
      const defaultContext = projectContext(spec, global);
      const first = await adapter.menuQuery({ endpoint: spec.id, params, context: defaultContext });
      outcomes.set(first.outcome, (outcomes.get(first.outcome) ?? 0) + 1);
      const reads = [{ response: first, context: defaultContext, path: 'data' }];
      if (first.outcome !== 'ok') {
        // Apply-mode endpoints can have no target, or nothing in the default period, on first entry. Reuse the
        // conformance sample so a default error or empty answer cannot hide equipment in its successful response.
        const appliedContext = projectContext(spec, { ...global, ...applied, ...context });
        const sample = await adapter.menuQuery({ endpoint: spec.id, params, context: appliedContext });
        reads.push({ response: sample, context: appliedContext, path: 'sample.data' });
        scopedSamples += 1;
      }
      const owner = `${menu.id} · ${spec.id}`;
      const last = reads.at(-1)!;
      sampleOutcomes.set(last.response.outcome, (sampleOutcomes.get(last.response.outcome) ?? 0) + 1);
      const answered = reads.filter(read => isAnswered(read.response.outcome));
      if (!answered.length) {
        const missing = missingRequiredContext(spec.requiredContext ?? [], last.context);
        const alternatives = spec.requiredAnyContext ?? [];
        if (alternatives.length && missingRequiredContext(alternatives, last.context).length === alternatives.length) {
          missing.push(...alternatives);
        }
        violations.add(`${owner}: default ${first.outcome}; applied ${last.response.outcome}: ${last.response.message ?? 'no message'}${missing.length ? `; missing Context: ${missing.join(', ')}` : ''}`);
        continue;
      }
      const fields = RESPONSE_FIELDS[spec.id] ?? {};
      const ids = answered.flatMap(read => [...equipmentReferences(read.response.data, fields, read.path)]);
      if (answered.some(read => read.response.outcome === 'ok') && !ids.length && !NO_EQUIPMENT_IDS.has(spec.id)) {
        violations.add(`${owner}: successful sample yielded zero equipment IDs`);
      }
      if (ids.length) endpointsWithIds += 1;
      for (const [path, id] of ids) {
        references += 1;
        if (!master.has(id)) violations.add(`${owner} · ${path}: ${id}`);
      }
    }
  }
  const summary = `Mock Scope: ${registry.menus.length} menus, ${menusWithResponses} with endpoints, ${endpoints} endpoint declarations, ${scopeFree} Scope-free endpoints, ${scopedSamples} applied retries, ${endpointsWithIds} responses with ${references} ID references. Default outcomes: ${JSON.stringify(Object.fromEntries(outcomes))}; final outcomes: ${JSON.stringify(Object.fromEntries(sampleOutcomes))}`;
  return { endpoints, references, violations: [...violations], summary };
}

function describeMockScope(
  samples: readonly Sample[],
  adapter: PlatformAdapter,
  master: ReadonlySet<string>,
  applied: Partial<GlobalContext>,
  asGranted: (check: () => Promise<void>) => Promise<void>,
) {
  describe('registered mock response equipment IDs', () => {
    it('uses equipment from the Scope master', () => asGranted(async () => {
      const { endpoints, references, violations, summary } = await scanMockScope(samples, adapter, master, applied);
      console.info(summary);
      expect(endpoints).toBe(samples.length);
      expect(references).toBeGreaterThan(0);
      expect(violations).toEqual([]);
    }), 30_000);
  });
}

const endpoints = MOCK_ENDPOINTS;
const GRANTED: RoleId = 'engineer';
const occurrenceEquipment = EQUIPMENT.find(row => row.equipmentId === SAMPLE_EQUIPMENT);
const anchor = occurrenceEquipment && jobsForEquipmentDay(occurrenceEquipment, '2026-09-25')[0]?.anchor;
if (!occurrenceEquipment || !anchor) throw new Error('Missing occurrence sample in mock equipment master');
const params: Record<string, Record<string, unknown>> = {
  ...ENDPOINT_PARAMS,
  'analytics.execution.occurrence': occurrenceParams(anchor),
  'analytics.productivity.drill': { level: 'equipment', room: occurrenceEquipment.room, stgroup: occurrenceEquipment.stgroup },
  'hwTime.trend': { rowIds: [`${SAMPLE_EQUIPMENT}.H1`] },
};
const samples = endpoints.map(({ spec }) => ({ spec, params: params[spec.id] ?? {}, context: sampleContext(spec.id) }));
const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints, registry, permissions: registry.permissions, latency: 0 });

function endpointSpec(id: string) {
  const endpoint = endpoints.find(entry => entry.spec.id === id);
  if (!endpoint) throw new Error(`Unregistered mock endpoint ${id}`);
  return endpoint.spec;
}

async function asRole<T>(role: RoleId, check: () => Promise<T>): Promise<T> {
  const previous = getRole();
  setRole(role);
  try { return await check(); } finally { setRole(previous); }
}

describeMockScope(samples, adapter, new Set(EQUIPMENT.map(row => row.equipmentId)), SAMPLE_CONTEXT, check => asRole('admin', check));

it('serves a dense 48-hour MCC summary and the same bars when an interior chunk is read alone', () => asRole('admin', async () => {
  // PHOTO0108 is the measuring equipment of the MCC synthetic source; every other equipment, PHOTO0103 included, is ordinary.
  const context = { scopeId: 'MEM', from: '2026-09-24T09:00:00', to: '2026-09-26T09:00:00', selection: ['PHOTO0108'] };
  const summary = await adapter.menuQuery({ endpoint: 'mcc.summary', context, params: {} });
  expect(summary.outcome).toBe('ok');
  const rows = summary.data as { from: string; to: string; version: string; started: number; moduleName: string | null }[];
  expect(new Set(rows.map(row => row.from)).size).toBe(96);
  expect([...new Set(rows.flatMap(row => row.moduleName === null ? [] : [row.moduleName]))]).toEqual([
    'LL1', 'LL2', 'LL3', 'LL4', 'VTM1', 'VTM2', 'VTM3', 'VTM4', 'PM1', 'PM2', 'PM3', 'PM4', 'PM5', 'PM6', 'PM7', 'PM8',
  ]);
  const firstDay = rows.filter(row => row.from < SAMPLE_CONTEXT.from).reduce((total, row) => total + row.started, 0);
  expect(firstDay).toBeGreaterThanOrEqual(300_000);
  expect(firstDay).toBeLessThanOrEqual(400_000);
  const chunk = rows.find(row => row.from === SAMPLE_CONTEXT.from);
  if (!chunk) throw new Error('Missing interior MCC chunk');
  const { from, to, version } = chunk;
  const full = await adapter.menuQuery({ endpoint: 'mcc.bars', context, params: { from, to, version } });
  const alone = await adapter.menuQuery({ endpoint: 'mcc.bars', context: { ...context, from, to }, params: { from, to, version } });
  expect(full.outcome).toBe('ok');
  expect(alone.outcome).toBe('ok');
  expect(alone.data).toEqual(full.data);

  const linksFull = await adapter.menuQuery({ endpoint: 'mcc.waferLinks', context, params: { from, to, version } });
  const linksAlone = await adapter.menuQuery({ endpoint: 'mcc.waferLinks', context: { ...context, from, to }, params: { from, to, version } });
  expect(linksFull.outcome).toBe('ok');
  expect(linksAlone.outcome).toBe('ok');
  expect(linksAlone.data).toEqual(linksFull.data);

  const visits = await adapter.menuQuery({ endpoint: 'mcc.waferVisits', context: { ...context, from, to }, params: {} });
  expect(visits.outcome).toBe('ok');

  const barsSpec = endpointSpec('mcc.bars');
  for (const id of ['mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions'] as const) {
    const spec = endpointSpec(id);
    expect(spec.permission).toBe(barsSpec.permission);
    expect(spec.requiresScope).toBe(barsSpec.requiresScope);
    expect(spec.limits?.maxEquipment).toBe(barsSpec.limits?.maxEquipment);
    expect(spec.context).toEqual(barsSpec.context);
    expect(spec.requiredContext).toEqual(barsSpec.requiredContext);
  }
}));

function countedMccAdapter() {
  const endpoints = MOCK_ENDPOINTS.filter(ep => ep.spec.menuId === 'mcc').map(ep => ({ ...ep, handle: vi.fn(ep.handle) }));
  return { client: createMockAdapter({ endpoints, registry, equipmentAxes: EQUIPMENT_AXES }), endpoints };
}

it.each([
  ['empty', []],
  ['duplicate', ['SECRET_VISIT', 'SECRET_VISIT']],
  ['blank', ['   ']],
  ['over the limit', Array.from({ length: 51 }, (_, i) => `SECRET_VISIT_${i}`)],
])('refuses %s visitIds at the MCC read boundary', (_label, visitIds) => asRole('engineer', async () => {
  const context = { ...sampleContext('mcc.visitMotions'), scopeId: 'MEM' };
  const { client, endpoints } = countedMccAdapter();
  const response = await client.menuQuery({ endpoint: 'mcc.visitMotions', context, params: { visitIds } });
  expect(response).toMatchObject({ outcome: 'error', data: null });
  expect(response.message).toMatch(/visitIds/);
  expect(response.message).not.toContain('SECRET_VISIT');
  for (const endpoint of endpoints) expect(endpoint.handle).not.toHaveBeenCalled();
}));

it.each([
  { label: 'missing permission', role: 'viewer', scopeId: 'MEM', selection: ['PHOTO0103'] },
  { label: 'ungranted site', role: 'engineer', scopeId: 'XIA', selection: ['PHOTO0103'] },
  { label: 'selection outside Scope', role: 'engineer', scopeId: 'FDRY', selection: ['PHOTO0103'] },
  { label: 'ungranted equipment room', role: 'engineer', scopeId: 'FDRY', selection: [
    EQUIPMENT.find(e => e.site === 'FDRY' && e.room !== 'PHOTO')!.equipmentId,
  ] },
] satisfies { label: string; role: RoleId; scopeId: string; selection: string[] }[])(
  'refuses $label before reading bars or wafer data',
  ({ role, scopeId, selection }) => asRole(role, async () => {
    const { client, endpoints } = countedMccAdapter();
    for (const endpoint of ['mcc.bars', 'mcc.waferLinks', 'mcc.waferVisits', 'mcc.lotVisits', 'mcc.visitMotions']) {
      const context = { ...sampleContext(endpoint), scopeId, selection };
      const result = await client.menuQuery({ endpoint, context, params: params[endpoint] ?? {} });
      expect(result, endpoint).toMatchObject({ outcome: 'forbidden', data: null });
    }
    for (const endpoint of endpoints) expect(endpoint.handle).not.toHaveBeenCalled();
  }),
);

function comparableMccEnvelope({ correlationId: _id, ...row }: ApiResponse<unknown>): string {
  return JSON.stringify(row);
}

it('returns the same equipment’s Lot and out-of-period Motions after the equipment gate', () => asRole('engineer', async () => {
  const context = { ...sampleContext('mcc.visitMotions'), scopeId: 'MEM', to: '2026-09-25T09:01:00' };
  const visitId = 'PHOTO0103:LL1:S663084:W0';
  const lot = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context, params: { visitId } });
  const lotColumns = (lot.data as ColumnarRows).columns;
  expect(lot.outcome).toBe('ok');
  expect(lotColumns.visitId).toEqual(expect.arrayContaining([visitId, 'PHOTO0103:LL1:S663084:W1']));
  const seed = (lotColumns.visitId as string[]).indexOf(visitId);
  const periodEnd = Date.parse(`${context.to}Z`);
  expect((lotColumns.leftAt as number[])[seed]).toBeGreaterThan(periodEnd);
  const motions = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context, params: { visitIds: [visitId] } });
  expect(motions.outcome).toBe('ok');
  const columns = (motions.data as ColumnarRows).columns;
  const stages = columns.motion as { values: string[]; at: number[] };
  const vent = stages.at.findIndex(index => stages.values[index] === 'Vent');
  expect(vent).toBeGreaterThanOrEqual(0);
  expect((columns.start as number[])[vent]).toBeGreaterThan(periodEnd);
}));

it('enforces permission, Scope, equipment-in-Scope, and per-equipment visitId on mcc.lotVisits and mcc.visitMotions', async () => {
  const validContext = { scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-25T09:30:00', selection: ['PHOTO0103'] };
  const validVisitId = 'PHOTO0103:LL1:S663084:W0';
  const otherEquipmentVisitId = 'PHOTO0105:LL1:S663084:W0';

  // 1. Authorized engineer on MEM succeeds.
  await asRole('engineer', async () => {
    const lotOk = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: validVisitId } });
    expect(lotOk.outcome).toBe('ok');
    const motionsOk = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId] } });
    expect(motionsOk.outcome).toBe('ok');

    const context = { ...validContext, selection: ['PHOTO0105'] };
    expect((await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context, params: { visitId: otherEquipmentVisitId } })).outcome).toBe('ok');
    expect((await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context, params: { visitIds: [otherEquipmentVisitId] } })).outcome).toBe('ok');
  });

  // 2. Without analytics:view permission (viewer): forbidden on both.
  await asRole('viewer', async () => {
    const lotDenied = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: validVisitId } });
    expect(lotDenied.outcome).toBe('forbidden');
    const motionsDenied = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId] } });
    expect(motionsDenied.outcome).toBe('forbidden');
  });

  // 3. Another Scope not granted to engineer: forbidden on both.
  const adminScopes = await asRole('admin', async () => adapter.session().scopes.map(s => s.id));
  const engineerScopes = await asRole('engineer', async () => new Set(adapter.session().scopes.map(s => s.id)));
  const otherScope = adminScopes.find(id => !engineerScopes.has(id));
  expect(otherScope).toBeDefined();
  await asRole('engineer', async () => {
    const otherScopeCtx = { ...validContext, scopeId: otherScope! };
    const lotOtherScope = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: otherScopeCtx, params: { visitId: validVisitId } });
    expect(lotOtherScope.outcome).toBe('forbidden');
    const motionsOtherScope = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: otherScopeCtx, params: { visitIds: [validVisitId] } });
    expect(motionsOtherScope.outcome).toBe('forbidden');
  });

  // 4. Equipment outside the chosen Scope (MEM): matches mcc.bars behavior (empty/refused, never ok).
  const outsideEq = EQUIPMENT.find(e => e.site === otherScope);
  expect(outsideEq).toBeDefined();
  const forbiddenEqVisitId = `${outsideEq!.equipmentId}:LL1:S663084:W0`;
  await asRole('admin', async () => {
    const context = { ...validContext, scopeId: otherScope!, selection: [outsideEq!.equipmentId] };
    expect((await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context, params: { visitId: forbiddenEqVisitId } })).outcome).toBe('ok');
    expect((await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context, params: { visitIds: [forbiddenEqVisitId] } })).outcome).toBe('ok');
  });
  await asRole('engineer', async () => {
    const outsideCtx = { ...validContext, selection: [outsideEq!.equipmentId] };
    const barsOutside = await adapter.menuQuery({ endpoint: 'mcc.bars', context: outsideCtx, params: { from: validContext.from, to: validContext.to, version: 'v1-any' } });
    const lotOutside = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: outsideCtx, params: { visitId: `${outsideEq!.equipmentId}:LL1:S663084:W0` } });
    const motionsOutside = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: outsideCtx, params: { visitIds: [`${outsideEq!.equipmentId}:LL1:S663084:W0`] } });
    expect(lotOutside.outcome).toBe(barsOutside.outcome);
    expect(motionsOutside.outcome).toBe(barsOutside.outcome);
    expect(lotOutside.outcome).not.toBe('ok');
    expect(motionsOutside.outcome).not.toBe('ok');
  });

  // 5. Nonexistent visit, visit of another equipment, and visit on an unauthorized/out-of-Scope equipment
  // all produce byte-equal `empty` answers apart from correlationId, with no message, id, or count.
  await asRole('engineer', async () => {
    const lotMissing = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: 'NO_SUCH_VISIT' } });
    const lotOther = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: otherEquipmentVisitId } });
    const lotHidden = await adapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: forbiddenEqVisitId } });
    expect(lotMissing.outcome).toBe('empty');
    expect(lotMissing.message).toBeUndefined();
    expect(comparableMccEnvelope(lotOther)).toBe(comparableMccEnvelope(lotMissing));
    expect(comparableMccEnvelope(lotHidden)).toBe(comparableMccEnvelope(lotMissing));

    const motionsMissing = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: ['NO_SUCH_VISIT'] } });
    const motionsOther = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [otherEquipmentVisitId] } });
    const motionsHidden = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [forbiddenEqVisitId] } });
    expect(motionsMissing.outcome).toBe('empty');
    expect(motionsMissing.message).toBeUndefined();
    expect(comparableMccEnvelope(motionsOther)).toBe(comparableMccEnvelope(motionsMissing));
    expect(comparableMccEnvelope(motionsHidden)).toBe(comparableMccEnvelope(motionsMissing));

    // Partial visitMotions leaves out missing/other-equipment/hidden visits without message, id, or count.
    const motionsSolo = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId] } });
    const motionsPartial = await adapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId, 'NO_SUCH_VISIT', otherEquipmentVisitId, forbiddenEqVisitId] } });
    expect(motionsPartial.outcome).toBe('ok');
    expect(motionsPartial.message).toBeUndefined();
    expect(motionsPartial.trust?.dataThrough).toBeTruthy();
    expect(motionsPartial.trust?.updatedAt).toBeTruthy();
    expect(comparableMccEnvelope(motionsPartial)).toBe(comparableMccEnvelope(motionsSolo));
  });

  // 6. Equipment access and equipment-bound lookup precede the row cap.
  const tightEndpoints = MOCK_ENDPOINTS
    .filter(ep => ep.spec.menuId === 'mcc')
    .map(ep =>
      ep.spec.id === 'mcc.lotVisits' || ep.spec.id === 'mcc.visitMotions'
        ? { ...ep, spec: { ...ep.spec, limits: { ...ep.spec.limits, maxRows: 5 } } }
        : ep,
    );
  const tightAdapter = createMockAdapter({ endpoints: tightEndpoints, registry, equipmentAxes: EQUIPMENT_AXES });
  await asRole('engineer', async () => {
    // Authorized request exceeds tight cap -> too_large.
    const lotCap = await tightAdapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: validVisitId } });
    expect(lotCap.outcome).toBe('too_large');
    const motionsCap = await tightAdapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId] } });
    expect(motionsCap.outcome).toBe('too_large');

    // Hidden visit (from out-of-Scope equipment whose unfiltered Lot/motions also exceed 5 rows) answers empty, never too_large.
    const hiddenVisitId = `${outsideEq!.equipmentId}:LL1:S663084:W0`;
    const lotHiddenCap = await tightAdapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: hiddenVisitId } });
    expect(lotHiddenCap.outcome).toBe('empty');
    const motionsHiddenCap = await tightAdapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [hiddenVisitId] } });
    expect(motionsHiddenCap.outcome).toBe('empty');

    // Out-of-Scope equipment selection answers forbidden (never too_large).
    const outsideCtx = { ...validContext, selection: [outsideEq!.equipmentId] };
    const lotOutsideCap = await tightAdapter.menuQuery({ endpoint: 'mcc.lotVisits', context: outsideCtx, params: { visitId: hiddenVisitId } });
    expect(lotOutsideCap.outcome).toBe('forbidden');
    const motionsOutsideCap = await tightAdapter.menuQuery({ endpoint: 'mcc.visitMotions', context: outsideCtx, params: { visitIds: [hiddenVisitId] } });
    expect(motionsOutsideCap.outcome).toBe('forbidden');
  });
  await asRole('viewer', async () => {
    // Missing permission answers forbidden, never too_large.
    const lotForbiddenCap = await tightAdapter.menuQuery({ endpoint: 'mcc.lotVisits', context: validContext, params: { visitId: validVisitId } });
    expect(lotForbiddenCap.outcome).toBe('forbidden');
    const motionsForbiddenCap = await tightAdapter.menuQuery({ endpoint: 'mcc.visitMotions', context: validContext, params: { visitIds: [validVisitId] } });
    expect(motionsForbiddenCap.outcome).toBe('forbidden');
  });
});

it('requires an equipment ID in a successful motionDays scope sample', () => asRole('admin', async () => {
  const spec = endpointSpec('hwTime.motionDays');
  const sample = { spec, params: params[spec.id] ?? {}, context: sampleContext(spec.id) };
  const missingIds = testAdapter({ session: adapter.session, defaultRangeTo: adapter.defaultRangeTo, menuQuery: async () => ({
    outcome: 'ok', data: { bounds: { lower: null, upper: null }, bins: [], days: [] }, assessments: [], trust: null, correlationId: 'scope-fixture',
  }) });
  const master = new Set(EQUIPMENT.map(row => row.equipmentId));
  const real = await scanMockScope([sample], adapter, master, SAMPLE_CONTEXT);
  expect(real.violations).toEqual([]);
  expect(real.references).toBeGreaterThan(0);
  const fault = await scanMockScope([sample], missingIds, master, SAMPLE_CONTEXT);
  expect(fault.violations).toEqual([`${spec.menuId} · ${spec.id}: successful sample yielded zero equipment IDs`]);
}));

it('reads the applied sample when the default period answers empty', () => asRole('admin', async () => {
  // An empty default answer must not end the check: the applied sample can still name equipment outside the master.
  const spec = endpointSpec('waferRuns.modules');
  let reads = 0;
  const stub: PlatformAdapter = Object.assign(Object.create(adapter) as PlatformAdapter, {
    menuQuery: async (request: Parameters<PlatformAdapter['menuQuery']>[0]) => {
      const reply = await adapter.menuQuery(request);
      if (request.endpoint !== spec.id) return reply;
      reads += 1;
      return reads === 1 ? { ...reply, outcome: 'empty' as const, data: [] }
        : { ...reply, outcome: 'ok' as const, data: [{ equipmentId: 'UNLISTED0001' }] };
    },
  });
  const sample = { spec, params: params[spec.id] ?? {}, context: sampleContext(spec.id) };
  const { violations } = await scanMockScope([sample], stub, new Set(EQUIPMENT.map(row => row.equipmentId)), SAMPLE_CONTEXT);
  expect(reads).toBe(2);
  expect(violations).toEqual([`${spec.menuId} · ${spec.id} · sample.data[0].equipmentId: UNLISTED0001`]);
}));

describe('HW Time matrix equipment membership', () => {
  const broadRooms = ['PHOTO', 'ETCH', 'CVD'];
  const alternateEquipment = 'CVD0150';
  const alternateDrill = { moduleType: 'AL', drillModule: 'AL1', drillMotion: 'Equalize' };
  const read = (endpoint: string, params: Record<string, unknown>, rooms = broadRooms) => {
    const spec = endpointSpec(endpoint);
    const global = { ...emptyGlobal, ...SAMPLE_CONTEXT, roomNames: rooms };
    return adapter.menuQuery({ endpoint, context: projectContext(spec, global), params });
  };

  it.each([
    { moduleType: 'AL', rooms: ['CVD'] },
    { moduleType: 'AL', rooms: broadRooms },
    { moduleType: 'PM', rooms: broadRooms },
  ])('measures every applied $moduleType member in $rooms', async ({ moduleType, rooms }) => {
    const expected = EQUIPMENT.filter(item => item.site === 'MEM' && rooms.includes(item.room))
      .map(item => item.equipmentId)
      .filter(id => (id === alternateEquipment) === (moduleType === 'AL'));
    const { hierarchy, matrix } = await asRole(GRANTED, async () => ({
      hierarchy: await read('hwTime.hierarchy', {}, rooms),
      matrix: await read('hwTime.matrix', { moduleType }, rooms),
    }));
    expect(hierarchy.outcome, hierarchy.message).toBe('ok');
    expect(matrix.outcome, matrix.message).toBe('ok');
    expect(hierarchy).toMatchObject({ outcome: 'ok', data: expect.arrayContaining([expect.objectContaining({ id: moduleType })]) });
    expect(matrix).toMatchObject({ outcome: 'ok', data: { equipment: expected } });
    const { cells, modules, limits } = matrix.data as {
      cells: { equipmentId: string; moduleId: string; module: { value: number } }[];
      modules: string[];
      limits: { maxRows: number };
    };
    expect(cells.map(cell => [cell.equipmentId, cell.moduleId])).toEqual(
      expected.flatMap(id => modules.map(moduleId => [id, moduleId])),
    );
    expect(cells.every(cell => Number.isFinite(cell.module.value))).toBe(true);
    expect(cells.length).toBeLessThanOrEqual(limits.maxRows);
  });

  const pmModule = { moduleType: 'PM', drillModule: 'PM1' };
  const pmMotion = { ...pmModule, drillMotion: 'Chuck' };
  it('includes a post-cap chart selection in the linked PM level, page and export', async () => {
    const equipmentId = 'CVD0147';
    const params = { ...pmMotion, motionEquipment: [equipmentId] };
    await asRole(GRANTED, async () => {
      const unselected = await read('hwTime.levelRows', pmMotion);
      expect(unselected).toMatchObject({ outcome: 'ok', data: { rows: expect.any(Array) } });
      const { rows } = unselected.data as { rows: { equipmentId: string }[] };
      const population = new Set(rows.map(row => row.equipmentId));
      expect(population.size).toBe(24);
      expect(population.has(equipmentId)).toBe(false);

      const level = await read('hwTime.levelRows', params);
      const paged = await read('hwTime.tableRows', { ...params, ...page });
      const exported = await read('hwTime.exportRows', { ...params, ids: null, sorting: [] });
      const selected = expect.objectContaining({ equipmentId });
      const detailRows = Array.from({ length: 4 }, () => selected);
      expect.soft(level).toMatchObject({ outcome: 'ok', data: { rows: detailRows, detail: { rows: detailRows } } });
      expect.soft(paged).toMatchObject({ outcome: 'ok', data: { rows: detailRows, total: 4 } });
      expect.soft(exported).toMatchObject({ outcome: 'ok', data: detailRows });
      if (paged.outcome !== 'ok') return;
      const pageRows = (paged.data as { rows: { id: string }[] }).rows;
      const detail = (level.data as { detail: { rows: { id: string }[] } }).detail;
      expect(detail.rows.map(row => row.id)).toEqual(pageRows.map(row => row.id));
      expect(exported.data).toEqual(pageRows);
      const byRowId = await read('hwTime.exportRows', { ...params, ids: [pageRows[0]!.id], sorting: [] });
      expect(byRowId).toMatchObject({ outcome: 'ok', data: [pageRows[0]] });
    });
  });

  it.each([
    ['hwTime.matrix', { moduleType: 'PM' }],
    ['hwTime.motionStats', pmModule],
    ['hwTime.runs', pmMotion],
    ['hwTime.distribution', pmMotion],
    ['hwTime.motionDays', pmMotion],
    ['hwTime.runRows', { ...pmMotion, ...page }],
    ['hwTime.equipmentDays', pmMotion],
  ] as const)('%s refuses 65 resolved equipment before generating observations', async (id, params) => {
    const endpoint = endpoints.find(entry => entry.spec.id === id);
    if (!endpoint) throw new Error(`Unregistered mock endpoint ${id}`);
    // Temporarily extend MEM/PHOTO in the world to 65 equipment so the mock engine's limits.maxEquipment gate runs before handle.
    const photo = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO');
    const extras = Array.from({ length: 65 - photo.length }, (_, index) => ({
      ...photo[0]!, equipmentId: `PHOTO${9000 + index}`,
    }));
    let handled = false;
    const probeAdapter = createMockAdapter({ registry, permissions: registry.permissions, latency: 0, endpoints: [{
      ...endpoint,
      handle: input => { handled = true; return endpoint.handle(input); },
    }] });
    const global = { ...emptyGlobal, ...SAMPLE_CONTEXT, roomNames: ['PHOTO'] };
    EQUIPMENT.push(...extras);
    try {
      const response = await asRole(GRANTED, () => probeAdapter.menuQuery({
        endpoint: id, context: projectContext(endpoint.spec, global), params,
      }));
      expect(response.outcome).toBe('too_large');
      expect(response.data).toBeNull();
      expect(handled).toBe(false);
    } finally {
      EQUIPMENT.splice(EQUIPMENT.length - extras.length, extras.length);
    }
  });

  const { drillMotion: _motion, ...alternateModule } = alternateDrill;
  const alternateRow = { equipmentId: alternateEquipment };
  it.each([
    ['hwTime.motionStats', alternateModule, { rows: [expect.objectContaining({ judgement: expect.objectContaining({ value: expect.any(Number) }) })] }],
    ['hwTime.runs', alternateDrill, { total: 3, daily: expect.arrayContaining([expect.objectContaining(alternateRow)]) }],
    ['hwTime.distribution', alternateDrill, { total: 3, equipment: 1 }],
    ['hwTime.motionDays', alternateDrill, { days: expect.arrayContaining([{ date: expect.any(String),
      equipment: [expect.objectContaining({ equipmentId: alternateEquipment })], binCounts: expect.any(Array) }]) }],
    ['hwTime.runRows', { ...alternateDrill, ...page }, {
      total: 3, rows: expect.arrayContaining([expect.objectContaining({ ...alternateRow, moduleId: 'AL1', motion: 'Equalize' })]),
    }],
    ['hwTime.equipmentDays', alternateDrill, { rows: expect.arrayContaining([expect.objectContaining(alternateRow)]) }],
    ['hwTime.levelRows', { moduleType: 'AL' }, { rows: [expect.objectContaining(alternateRow)] }],
    ['hwTime.tableRows', { moduleType: 'AL', ...page }, { rows: [expect.objectContaining(alternateRow)], total: 1 }],
    ['hwTime.exportRows', { moduleType: 'AL', ids: null, sorting: [] }, [expect.objectContaining(alternateRow)]],
  ] as const)('%s includes AL across PHOTO, ETCH and CVD', async (endpoint, params, data) => {
    const response = await asRole(GRANTED, () => read(endpoint, params));
    expect(response.outcome, response.message).toBe('ok');
    expect(response.data).toMatchObject(data);
  });
});
