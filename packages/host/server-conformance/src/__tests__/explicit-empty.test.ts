// The request of an «explicit empty set» check (checklist §3 step 6): what is empty is the checked set alone, and every step before it lets the
// request through. Each case runs against a server that follows the checklist's order and against one that ignores the checked set.
import { describe, expect, it } from 'vitest';
import {
  CONTEXT_FIELDS, emptyGlobal, missingRequiredContext, periodHours,
  type ApiResponse, type EndpointSpec, type GlobalContext, type MenuQuery, type PlatformAdapter,
} from '@ap/contracts';
import { planServerConformance } from '../plan/endpoints';
import { SET_KEYS } from '../helpers';
import type { ServerConformanceHarness } from '../types';

type Spec = EndpointSpec<unknown, unknown>;
type SetKey = (typeof SET_KEYS)[number];
type Capability = keyof Spec['context'];

const SAMPLE: Partial<GlobalContext> = {
  scopeId: 'S1', from: '2030-01-01T00:00:00', to: '2030-01-01T08:00:00',
  lineNames: ['L1'], prcGroups: ['G1'], roomNames: ['R1'], selection: ['E1'], lotIds: ['T1'], recipeIds: ['P1'],
};
/** The sets that decide which equipment is read. */
const EQUIPMENT_SETS: readonly SetKey[] = ['lineNames', 'prcGroups', 'roomNames', 'selection'];
const CAPABILITY: Record<SetKey, Capability> = {
  lineNames: 'line', prcGroups: 'prcGroup', roomNames: 'roomNames', selection: 'selection', lotIds: 'lot', recipeIds: 'recipe',
};

const ALL_SETS = Object.values(CAPABILITY);

function endpoint(over: Partial<Spec>): Spec {
  const context = Object.fromEntries([...Object.keys(CONTEXT_FIELDS).map(key => [key, 'not-applicable']), ['time', 'apply'], ...ALL_SETS.map(key => [key, 'apply'])]);
  return { id: 'syn.read', kinds: ['collection'], permission: 'menu:syn:view', requiresScope: true, paramKeys: [], context, ...over } as unknown as Spec;
}

/** Checklist §3 steps 1, 5 and 6, in that order. `ignored`: a set whose `[]` the server reads as no constraint. */
function judge(spec: Spec, context: GlobalContext, ignored?: SetKey, rows = true, refuses?: (context: GlobalContext) => boolean): ApiResponse<unknown> {
  const answer = (outcome: ApiResponse<unknown>['outcome'], message?: string) =>
    ({ outcome, data: outcome === 'ok' ? ['row'] : null, assessments: [], trust: null, correlationId: 'syn', ...(message ? { message } : {}) }) as ApiResponse<unknown>;
  if (context.from === null || context.to === null) return answer('error', 'time needs from and to');
  if (missingRequiredContext(spec.requiredContext ?? [], context).length > 0) return answer('error', 'required');
  const any = spec.requiredAnyContext ?? [];
  if (any.length > 0 && missingRequiredContext(any, context).length === any.length) return answer('error', 'one of');
  if (context.membershipBasis === 'asOf' && context.condition == null && context.prcGroups == null) return answer('error', 'orphaned asOf');
  if (refuses?.(context)) return answer('error', 'params');
  const { maxHours, maxEquipment } = spec.limits ?? {};
  if (maxHours !== undefined && periodHours(context)! > maxHours && !context.selection?.length) return answer('too_large', 'hours');
  if (maxEquipment !== undefined && context.condition == null && EQUIPMENT_SETS.every(key => context[key] === null || key === ignored && context[key]!.length === 0)) return answer('too_large', 'equipment');
  return answer(SET_KEYS.some(key => key !== ignored && context[key]?.length === 0) ? 'empty' : rows ? 'ok' : 'empty');
}

/** The planner reads the port samples even though these cases run no port check. */
const PORTS = {
  entity: { ref: { type: 'syn', id: '1', scopeId: 'S1' }, permission: 'menu:syn:view' },
  annotation: { chartId: 'syn', from: SAMPLE.from, to: SAMPLE.to, permission: 'menu:syn:view' },
  usage: { name: 'entry', menuId: 'syn', spaceId: 'syn', path: '/syn', at: 0, sessionId: 'tab' },
  clientError: { correlationId: 'syn', menuId: 'syn', spaceId: 'syn', path: '/syn', name: 'Error' },
};

function check(spec: Spec, target: SetKey, sample: Partial<GlobalContext> = {}, rows = true, refuses?: (context: GlobalContext) => boolean) {
  let ignored: SetKey | undefined;
  const requests: GlobalContext[] = [];
  const adapter = {
    menuQuery: async (request: MenuQuery) => { requests.push(request.context as GlobalContext); return judge(spec, requests.at(-1)!, ignored, rows, refuses); },
  } as unknown as PlatformAdapter;
  const harness = {
    adapter, context: { ...emptyGlobal, ...SAMPLE }, cases: [{ spec, params: {}, context: sample }], foreignScopeId: 'S2', ports: PORTS,
    withoutPermission: async (_permission: unknown, run: () => unknown) => run(),
  } as unknown as ServerConformanceHarness;
  const planned = planServerConformance(harness).filter(c => (c.baseId ?? c.id).startsWith(`${spec.id} · explicit empty ${target}: `));
  expect(planned).toHaveLength(1);
  const run = async (server?: SetKey) => { ignored = server; requests.length = 0; const problem = await planned[0]!.run(); return { problem, sent: requests[0]!, control: requests[1], requests: [...requests] }; };
  return { id: planned[0]!.id, mode: planned[0]!.mode, run };
}

describe('an explicit empty set check', () => {
  it.each(SET_KEYS)('keeps the applied period when time is one of the alternatives (%s)', async (target) => {
    const probe = check(endpoint({ requiredAnyContext: ['time', CAPABILITY[target]] }), target);
    expect(await probe.run()).toMatchObject({ problem: null, sent: { from: SAMPLE.from, to: SAMPLE.to, [target]: [] } });
    expect((await probe.run(target)).problem).toEqual(expect.stringContaining('expected empty, got ok'));
  });

  it.each(SET_KEYS)('clears another set the sample leaves empty, so a server that ignores %s fails', async (target) => {
    const other: SetKey = target === 'lotIds' ? 'recipeIds' : 'lotIds';
    const probe = check(endpoint({}), target, { [other]: [] });
    expect((await probe.run(target)).problem).toEqual(expect.stringContaining('expected empty, got ok'));
    expect(await probe.run()).toMatchObject({ problem: null, sent: { [target]: [], [other]: null } });
  });

  it('is skipped with the reason when the other empty set is required', () => {
    const spec = endpoint({ requiredContext: ['selection'] });
    expect(check(spec, 'roomNames', { selection: [] })).toMatchObject({
      mode: 'skipped', id: 'syn.read · explicit empty roomNames: [] → empty with no assessments and no trust — the sample leaves selection empty',
    });
    expect(check(spec, 'selection', { selection: [] }).mode).toBe('granted');
  });

  it('is skipped when the only present alternative is the other empty set', () => {
    const probe = check(endpoint({ requiredAnyContext: ['roomNames', 'selection'] }), 'lotIds', { roomNames: null, selection: [] });
    expect(probe).toMatchObject({ mode: 'skipped' });
    expect(probe.id).toContain(' — the sample leaves selection empty');
  });

  it('keeps the Selection that lets a period over maxHours through', async () => {
    const probe = check(endpoint({ requiredAnyContext: ['roomNames', 'selection'], limits: { maxHours: 2 } }), 'roomNames');
    expect(await probe.run()).toMatchObject({ problem: null, sent: { roomNames: [], selection: ['E1'] } });
    expect((await probe.run('roomNames')).problem).toContain('expected empty, got ok');
  });

  it('is skipped for Selection when the sample period is over maxHours, and runs when it is within', async () => {
    const spec = endpoint({ requiredAnyContext: ['roomNames', 'selection'], limits: { maxHours: 2 } });
    expect(check(spec, 'selection')).toMatchObject({
      mode: 'skipped', id: 'syn.read · explicit empty selection: [] → empty with no assessments and no trust — the sample period is over maxHours',
    });
    expect(await check(spec, 'selection', { to: '2030-01-01T02:00:00' }).run()).toMatchObject({ problem: null, sent: { roomNames: null, selection: [] } });
  });

  it('keeps what narrows the equipment when maxEquipment is declared and the checked set does not', async () => {
    const spec = endpoint({ requiredAnyContext: ['line', 'prcGroup', 'roomNames', 'selection', 'lot'], limits: { maxEquipment: 1 } });
    const lots = check(spec, 'lotIds');
    expect(await lots.run()).toMatchObject({ problem: null, sent: { lotIds: [], selection: ['E1'] } });
    expect((await lots.run('lotIds')).problem).toContain('expected empty, got ok');
    expect(await check(spec, 'roomNames').run()).toMatchObject({ problem: null, sent: { roomNames: [], selection: null } });
  });

  it.each(['lotIds', 'recipeIds'] as const)('clears an empty equipment set when a Selection bounds the equipment (%s)', async (target) => {
    const probe = check(endpoint({ limits: { maxEquipment: 1 } }), target, { roomNames: [] });
    expect((await probe.run(target)).problem).toEqual(expect.stringContaining('expected empty, got ok'));
    expect(await probe.run()).toMatchObject({ problem: null, sent: { [target]: [], roomNames: null, selection: ['E1'] } });
  });

  it('keeps a condition that alone narrows the equipment', async () => {
    const base = endpoint({ requiredAnyContext: ['condition', 'lot'], limits: { maxEquipment: 1 } });
    const probe = check({ ...base, context: { ...base.context, condition: 'apply' } }, 'lotIds', {
      condition: { model: ['M1'] }, lineNames: null, prcGroups: null, roomNames: null, selection: null,
    });
    expect(await probe.run()).toMatchObject({ problem: null, sent: { lotIds: [], condition: { model: ['M1'] } } });
    expect((await probe.run('lotIds')).problem).toEqual(expect.stringContaining('expected empty, got ok'));
  });

  it('clears asOf together with the empty PRC groups it belonged to', async () => {
    const probe = check(endpoint({}), 'lotIds', { prcGroups: [], membershipBasis: 'asOf' });
    expect(await probe.run()).toMatchObject({ problem: null, sent: { lotIds: [], prcGroups: null, membershipBasis: null } });
  });

  it.each(SET_KEYS)('is no pass when an endpoint without kinds has no rows in the sample (%s)', async (target) => {
    const spec = endpoint({ kinds: [] });
    for (const server of [undefined, target]) {
      expect((await check(spec, target, {}, false).run(server)).problem).toEqual({ skipped: expect.stringContaining(`no rows to tell an ignored empty ${target}`) });
    }
    expect((await check(spec, target).run()).problem).toBeNull();
  });

  it.each([
    ['required', { requiredContext: ['lot'] }], ['the only alternative left', { requiredAnyContext: ['lot', 'roomNames'] }],
  ] as const)('is no pass without rows when the set is %s', async (_name, over) => {
    const spec = endpoint({ kinds: [], ...over } as Partial<Spec>);
    expect((await check(spec, 'lotIds', {}, false).run('lotIds')).problem).toEqual({ skipped: expect.stringContaining('no rows to tell') });
    const withRows = await check(spec, 'lotIds').run();
    expect(withRows).toMatchObject({ problem: null, sent: { lotIds: [] } });
    expect(withRows.control).toEqual({ ...withRows.sent, lotIds: ['T1'] });
  });

  it('judges the set beside the other alternatives when the params name one of them, and reports the rest as skipped', async () => {
    const spec = endpoint({ requiredAnyContext: ['roomNames', 'selection'] });
    const probe = check(spec, 'roomNames', {}, true, context => context.selection?.[0] !== 'E1');
    expect((await probe.run()).problem).toEqual({ skipped: expect.stringContaining('not accepted with roomNames as its only alternative') });
    expect((await probe.run('roomNames')).problem).toEqual(expect.stringContaining('expected empty, got ok'));
  });

  it('is no failure when the params need the other set the sample leaves empty', async () => {
    const spec = endpoint({ requiredAnyContext: ['roomNames', 'selection'] });
    const probe = check(spec, 'roomNames', { selection: [] }, true, context => context.selection === null);
    expect((await probe.run()).problem).toEqual({ skipped: expect.stringContaining('not accepted with roomNames as its only alternative') });
    const beside = check(endpoint({}), 'roomNames', { selection: [] }, true, context => context.selection === null);
    expect((await beside.run()).problem).toEqual({ skipped: expect.stringContaining('not accepted with selection cleared') });
  });

  it.each([
    ['required', { requiredContext: ['lot'] }, {}],
    ['the only present alternative', { requiredAnyContext: ['lot', 'roomNames'] }, { roomNames: null }],
  ] as const)('sends no request the declaration refuses when the set is %s and empty in the sample', async (_name, over, sample) => {
    const run = await check(endpoint({ kinds: [], ...over } as Partial<Spec>), 'lotIds', { ...sample, lotIds: [] }).run();
    expect(run.problem).toEqual({ skipped: expect.stringContaining('the sample has no lotIds value') });
    expect(run.requests.map(sent => sent.lotIds)).not.toContain(null);
  });

  it('compares beside the other alternatives when the sample has no value for the set', async () => {
    const spec = endpoint({ kinds: [], requiredAnyContext: ['lot', 'roomNames'] });
    const probe = check(spec, 'lotIds', { lotIds: null });
    const run = await probe.run();
    expect(run.problem).toBeNull();
    expect(run.requests.map(sent => [sent.lotIds, sent.roomNames])).toEqual([[[], null], [[], ['R1']], [null, ['R1']]]);
    expect((await probe.run('lotIds')).problem).toEqual(expect.stringContaining('expected empty, got ok'));
    expect((await check(spec, 'lotIds', { lotIds: null }, false).run()).problem).toEqual({ skipped: expect.stringContaining('no rows to tell') });
  });

  it('fails a server that refuses the empty set as the only alternative although it accepts a value there', async () => {
    const spec = endpoint({ requiredAnyContext: ['roomNames', 'selection'] });
    const probe = check(spec, 'roomNames', {}, true, context => context.selection === null && context.roomNames?.length === 0);
    expect((await probe.run()).problem).toEqual(expect.stringContaining('expected empty, got error'));
  });

  it('sends the checked set as the only alternative when nothing else must stay', async () => {
    const probe = check(endpoint({ requiredAnyContext: ['roomNames', 'selection'] }), 'roomNames');
    expect(await probe.run()).toMatchObject({ problem: null, sent: { roomNames: [], selection: null, lineNames: ['L1'] } });
  });
});
