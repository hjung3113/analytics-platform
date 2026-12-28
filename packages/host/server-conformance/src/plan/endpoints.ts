import { CONTEXT_FIELDS, emptyGlobal, missingRequiredContext, type ApiResponse, type GlobalContext, type MenuQuery, isAnswered, wallClockEpochMs } from '@ap/contracts';
import type { ConformanceCheck, PortMethod, ServerConformanceHarness } from '../types';
import { CONTEXT_KEYS, SET_KEYS, UNKNOWN_ENDPOINT, UNKNOWN_KEY, assessmentProblem, baseRequest, describeResponse, expectOutcome, missingEnvelopeKey, sameKinds, trustProblem } from '../helpers';
import { planActionChecks } from './actions';
import { planConditionChecks } from './conditions';
import { planPortChecks } from './ports';
import { planGrantWithdrawalCheck } from './ports/entity';
import { SAVED_VIEW_PORT_METHODS } from './ports/saved-views';
import { ADDRESS_STATE_PORT_METHODS } from './ports/address-states';
import { SHARE_SNAPSHOT_PORT_METHODS } from './ports/share-snapshots';
import { planSelectionPortChecks } from './ports/selection-ports';

const shiftWallClockSeconds = (value: string, deltaSeconds: number): string =>
  new Date(new Date(`${value}Z`).getTime() + deltaSeconds * 1000).toISOString().slice(0, 19);

/** Context that decides which equipment is read, so clearing it can raise the count `limits.maxEquipment` is judged on. */
const EQUIPMENT_FIELDS: readonly (keyof GlobalContext)[] = ['lineNames', 'prcGroups', 'roomNames', 'condition', 'selection'];

/** The checks one harness implies, derived synchronously from the declarations (stable test names). */
export function planServerConformance(harness: ServerConformanceHarness): ConformanceCheck[] {
  const send = (req: unknown) => () => harness.adapter.menuQuery(req as MenuQuery);
  const checks: ConformanceCheck[] = [{
    id: 'unknown endpoint → error',
    mode: 'granted',
    uses: ['menuQuery'],
    run: expectOutcome(send({ endpoint: UNKNOWN_ENDPOINT, context: {}, params: {} }), 'error', 'an unregistered endpoint id'),
  }];

  for (const c of harness.cases) {
    const caseStart = checks.length;
    const { spec } = c;
    const base = baseRequest(harness, c);
    const applied = Object.keys(base.context) as (keyof GlobalContext)[];
    const name = (what: string) => `${spec.id} · ${what}`;

    const alternatives = spec.requiredAnyContext ?? [];
    const noSample = missingRequiredContext(spec.requiredContext ?? [], base.context).length > 0
      || (alternatives.length > 0 && missingRequiredContext(alternatives, base.context).length === alternatives.length);
    checks.push({
      id: name('granted request succeeds with exactly the declared assessment kinds'),
      mode: 'granted',
      uses: ['menuQuery'],
      run: async () => {
        const r = await harness.adapter.menuQuery(base);
        if (!isAnswered(r.outcome)) return `expected ok or empty, got ${describeResponse(r)}`;
        const missing = missingEnvelopeKey(r, 'assessments');
        if (missing) return missing;
        if (SET_KEYS.some(key => Array.isArray(base.context[key]) && base.context[key]!.length === 0)) {
          const missingTrust = missingEnvelopeKey(r, 'trust');
          if (missingTrust) return missingTrust;
          if (r.outcome !== 'empty' || r.assessments.length > 0 || r.trust !== null) return 'an explicit empty set is answered without reading a source (06 §19): empty, no assessments, null trust';
          return null;
        }
        if (!sameKinds(r.assessments, spec.kinds)) {
          return `assessments [${r.assessments.map(a => a.kind).join(', ')}] ≠ declared [${spec.kinds.join(', ')}]`;
        }
        return null;
      },
    });
    checks.push({
      id: name('granted response assessments are well-formed (06 §19)'),
      mode: 'granted',
      uses: ['menuQuery'],
      run: async () => {
        const r = await harness.adapter.menuQuery(base);
        if (!isAnswered(r.outcome)) return `expected ok or empty, got ${describeResponse(r)}`;
        const missing = missingEnvelopeKey(r, 'assessments');
        if (missing) return missing;
        return assessmentProblem(r.assessments, r.outcome);
      },
    });
    checks.push({
      id: name('granted response trust is null or complete (06 §18)'),
      mode: 'granted',
      uses: ['menuQuery'],
      run: async () => {
        const r = await harness.adapter.menuQuery(base);
        if (!isAnswered(r.outcome)) return `expected ok or empty, got ${describeResponse(r)}`;
        const missing = missingEnvelopeKey(r, 'trust');
        if (missing) return missing;
        return trustProblem(r.trust);
      },
    });
    checks.push({
      id: name('unknown top-level request key → error'),
      mode: 'granted',
      uses: ['menuQuery'],
      run: expectOutcome(send({ ...base, permission: spec.permission }), 'error', 'the client must not be able to send permission or any other extra key'),
    });
    checks.push({
      id: name('unknown params key → error'),
      mode: 'granted',
      uses: ['menuQuery'],
      run: expectOutcome(send({ ...base, params: { ...c.params, [UNKNOWN_KEY]: 1 } }), 'error', 'params outside paramKeys'),
    });

    // Every declared key is its own check: a server that validates only a sampled key must not pass (#146 review).
    for (const key of CONTEXT_KEYS.filter(k => !applied.includes(k))) {
      checks.push({
        id: name(`non-applied Context key ${key} → error`),
        mode: 'granted',
        uses: ['menuQuery'],
        run: expectOutcome(send({ ...base, context: { ...base.context, [key]: emptyGlobal[key] } }), 'error', 'a key the endpoint does not apply (Q3)'),
      });
    }
    for (const key of spec.requiredContext ?? []) {
      for (const mutation of ['null', 'omitted'] as const) {
        const context = { ...base.context };
        for (const field of CONTEXT_FIELDS[key]) {
          if (mutation === 'omitted') delete context[field];
          else context[field] = null;
        }
        checks.push({ id: name(`required ${key} ${mutation} → error`), mode: 'granted', uses: ['menuQuery'],
          run: expectOutcome(send({ ...base, context }), 'error', 'a required Context item must be present') });
      }
    }
    /** Keeps the projection valid when a mutation clears both owners of membershipBasis. */
    const clearOrphanedBasis = (context: Partial<GlobalContext>) => {
      if (applied.includes('membershipBasis') && context.condition == null && context.prcGroups == null) context.membershipBasis = null;
    };
    const withoutAlternatives = { ...base.context };
    const alternativeFields = new Set(alternatives.flatMap(key => CONTEXT_FIELDS[key]));
    if (alternatives.length > 0) {
      for (const field of alternativeFields) withoutAlternatives[field] = null;
      clearOrphanedBasis(withoutAlternatives);
      checks.push({
        id: name('requiredAnyContext all null → error'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: expectOutcome(send({ ...base, context: withoutAlternatives }), 'error', 'at least one required Context alternative must be present'),
      });
    }
    for (const key of applied) {
      const context = { ...base.context };
      delete context[key];
      checks.push({
        id: name(`missing applied Context key ${key} → error`),
        mode: 'granted',
        uses: ['menuQuery'],
        run: expectOutcome(send({ ...base, context }), 'error', 'an applied key absent from the request (Q9)'),
      });
    }
    if (spec.context.time === 'apply') {
      checks.push({
        id: name('time applied with a null from → error'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: expectOutcome(send({ ...base, context: { ...base.context, from: null } }), 'error', 'an applied period must be absolute'),
      });
    }
    if (spec.chunk !== undefined && typeof base.context.from === 'string' && typeof base.context.to === 'string') {
      // These refusals are judged before data. A fixed valid period leaves room for both boundary probes.
      const ctxFrom = '2030-01-01T00:00:00';
      const ctxTo = '2030-01-01T00:00:01';
      const baseParams = (typeof c.params === 'object' && c.params !== null ? c.params : {}) as Record<string, unknown>;
      const valid = { ...baseParams, from: ctxFrom, to: ctxTo, version: 'v1' };
      const outside = 'chunk window must lie within context.from and context.to';
      const version = 'chunk param version must be a non-blank string of at most 200 characters';
      const chunkRefusals: [string, Record<string, unknown>, string, Partial<GlobalContext>?][] = [
        ['chunk from before context.from → error', { ...valid, from: shiftWallClockSeconds(ctxFrom, -1), to: ctxFrom }, outside],
        ['chunk to after context.to → error', { ...valid, from: ctxTo, to: shiftWallClockSeconds(ctxTo, 1) }, outside],
        ['chunk reversed window (from >= to) → error', { ...valid, from: ctxTo, to: ctxFrom }, 'chunk param from must be before to'],
        ['chunk impossible calendar date → error', { ...valid, from: '2026-02-30T00:00:00' }, 'chunk params from and to must be calendar times YYYY-MM-DDTHH:mm:ss'],
        ['chunk blank version → error', { ...valid, version: '   ' }, version],
        ['chunk version over 200 chars → error', { ...valid, version: 'v'.repeat(201) }, version],
      ];
      // A cap beyond the calendar's representable range cannot be exceeded by any well-formed part.
      const earliest = '0100-01-01T00:00:00';
      const latest = '9999-12-31T23:59:59';
      const availableSeconds = (Date.parse(`${latest}Z`) - Date.parse(`${earliest}Z`)) / 1000;
      const overCapSeconds = spec.chunk.maxMinutes * 60 + 1;
      if (overCapSeconds <= availableSeconds) {
        const to = shiftWallClockSeconds(earliest, overCapSeconds);
        chunkRefusals.splice(2, 0, ['chunk window longer than maxMinutes → error',
          { ...valid, from: earliest, to }, 'chunk window exceeds chunk.maxMinutes', { from: earliest, to }]);
      }
      for (const [label, params, message, contextOver] of chunkRefusals) {
        const request = { ...base, context: { ...base.context, from: ctxFrom, to: ctxTo, ...contextOver }, params };
        checks.push({
          id: name(label),
          mode: 'granted',
          uses: ['menuQuery'],
          run: async () => {
            const result = await send(request)();
            if (result.outcome !== 'error' || result.message !== message) {
              return `expected error with ${message}, got ${describeResponse(result)}`;
            }
            return result.data === null ? null : 'a chunk refusal must carry no data';
          },
        });
      }
    }
    if (spec.context.metric === 'apply') {
      checks.push({
        id: name('metricVersion without metricId → error'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: expectOutcome(send({ ...base, context: { ...base.context, metricId: null, metricVersion: '1' } }), 'error', 'the metric pair travels together (06 §6.1)'),
      });
    }
    if (spec.requiresScope) {
      checks.push({
        id: name('a site without a grant → forbidden'),
        mode: 'granted',
        uses: ['menuQuery'],
        needsSites: true,
        run: expectOutcome(send({ ...base, context: { ...base.context, scopeId: harness.foreignScopeId } }), 'forbidden', 'Scope is re-validated per request'),
      });
      checks.push({
        id: name('a null Scope → forbidden'),
        mode: 'granted',
        uses: ['menuQuery'],
        needsSites: true,
        run: expectOutcome(send({ ...base, context: { ...base.context, scopeId: null } }), 'forbidden', 'a Scope-requiring endpoint has no site to read'),
      });
    }
    // An empty set is judged last (checklist §3 step 6), so its request keeps every value an earlier step needs and leaves no other set empty.
    const mandatoryFields = new Set((spec.requiredContext ?? []).flatMap(key => CONTEXT_FIELDS[key]));
    const { from, to } = base.context;
    const [start, end] = [from, to].map(value => typeof value === 'string' ? wallClockEpochMs(value) : null);
    const overMaxHours = spec.limits?.maxHours !== undefined && start != null && end != null && (end - start) / 3_600_000 > spec.limits.maxHours;
    // A named Selection bounds the resolved equipment by itself; without one, everything that narrows it stays.
    const equipmentBound = base.context.selection?.length ? ['selection'] as const : EQUIPMENT_FIELDS;
    for (const emptySet of SET_KEYS.filter(key => applied.includes(key))) {
      const mustStay = (field: keyof GlobalContext) => field !== emptySet && base.context[field] != null && (
        mandatoryFields.has(field)
        || CONTEXT_FIELDS.time.some(bound => bound === field)
        || (overMaxHours && field === 'selection')
        || (spec.limits?.maxEquipment !== undefined && !EQUIPMENT_FIELDS.includes(emptySet) && equipmentBound.some(kept => kept === field)));
      // A set alternative is the sole present alternative unless another one must stay.
      const alone = alternativeFields.has(emptySet) && ![...alternativeFields].some(mustStay);
      const withOnlySetEmpty = (sample: Partial<GlobalContext>) => {
        const context: Partial<GlobalContext> = { ...sample, [emptySet]: [] };
        for (const key of SET_KEYS) if (key !== emptySet && context[key]?.length === 0 && !mustStay(key)) context[key] = null;
        clearOrphanedBasis(context);
        return context;
      };
      const context = withOnlySetEmpty(alone ? withoutAlternatives : base.context);
      const otherEmpty = SET_KEYS.filter(key => key !== emptySet && base.context[key]?.length === 0);
      const masked = otherEmpty.find(mustStay)
        ?? (alternatives.length > 0 && missingRequiredContext(alternatives, context).length === alternatives.length ? otherEmpty[0] : undefined);
      const noRequest = emptySet === 'selection' && overMaxHours ? 'the sample period is over maxHours'
        : masked ? `the sample leaves ${masked} empty` : undefined;
      const id = name(`explicit empty ${emptySet}: [] → empty with no assessments and no trust`);
      checks.push({
        id: noRequest ? `${id} — ${noRequest}` : id,
        ...(noRequest ? { baseId: id } : {}),
        mode: noRequest ? 'skipped' : 'granted',
        uses: ['menuQuery'],
        run: async () => {
          const ask = (sent: Partial<GlobalContext>) => harness.adapter.menuQuery({ ...base, context: sent });
          const judge = (r: ApiResponse<unknown>) => {
            if (r.outcome !== 'empty') return `expected empty, got ${describeResponse(r)}`;
            const missing = missingEnvelopeKey(r, 'assessments') ?? missingEnvelopeKey(r, 'trust');
            if (missing) return missing;
            if (r.assessments.length > 0 || r.trust !== null) return 'an explicit empty set is answered without reading a source (06 §19): no assessments, null trust';
            return null;
          };
          // A request whose answer alone does not decide is compared with its control, the same request with the sample's own value in the set.
          // A refusal is the server's fault only when the control is answered; without a declared kind an ordinary answer with no rows looks the
          // same as an explicit empty one, so a pass needs a control with rows.
          const value = base.context[emptySet]?.length ? base.context[emptySet] : null;
          let refused: string | undefined;
          let reason = '';
          for (const sole of alone ? [true, false] : [false]) {
            const sent = sole ? context : withOnlySetEmpty(base.context);
            const answer = await ask(sent);
            const problem = judge(answer);
            const decided = () => problem ?? (refused ? { skipped: refused } : null);
            if (problem ? isAnswered(answer.outcome) : spec.kinds.length > 0) return decided();
            const cleared = otherEmpty.filter(key => sent[key] === null);
            const shape = sole ? `with ${emptySet} as its only alternative` : `with ${cleared.length > 0 ? `${cleared.join(', ')} cleared` : 'its own values'}`;
            const filled = { ...sent, [emptySet]: value };
            clearOrphanedBasis(filled);
            // Without a value the control would lack Context the declaration requires, so the server must refuse it whatever it does with the set.
            if (missingRequiredContext(spec.requiredContext ?? [], filled).length > 0
              || (alternatives.length > 0 && missingRequiredContext(alternatives, filled).length === alternatives.length)) {
              reason = `the sample has no ${emptySet} value to compare ${shape}`;
            } else {
              const control = await ask(filled);
              if (problem ? isAnswered(control.outcome) : control.outcome === 'ok') return decided();
              reason = control.outcome === 'empty' ? `the sample has no rows to tell an ignored empty ${emptySet} by`
                : `the sample is not accepted ${shape}: ${describeResponse(control)}`;
            }
            if (problem) refused ??= reason;
          }
          return { skipped: refused ?? reason };
        },
      });
    }
    if (spec.limits?.maxRows === undefined && c.oversizeParams) {
      // A sample for a cap the endpoint does not declare is a harness mistake (wrong endpoint, or a cap assumed but missing).
      checks.push({
        id: name('oversizeParams given but the endpoint declares no maxRows'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: async () => 'the case carries an oversize sample, but the declaration has no limits.maxRows to judge it against',
      });
    }
    if (spec.limits?.maxRows !== undefined) {
      if (c.oversizeParams) {
        checks.push({
          id: name('oversize result over the declared maxRows → too_large with no data'),
          mode: 'granted',
          uses: ['menuQuery'],
          run: async () => {
            const r = await harness.adapter.menuQuery({ ...base, params: c.oversizeParams! });
            if (r.outcome !== 'too_large') {
              return `expected too_large over the declared maxRows ${spec.limits!.maxRows}, got ${describeResponse(r)}`;
            }
            if (r.data !== null) return 'a too_large answer carries no data';
            return null;
          },
        });
      } else {
        // Visible not-covered entry (#175 review P2-3): the declaration exists, so the gap must not vanish — the
        // vitest suite reports it as `it.skip` and the plan/run list it, instead of silently skipping the rule.
        checks.push({
          id: name('declares maxRows but has no oversizeParams sample — oversize check not run'),
          // Declared by the runnable check's id, so a known limitation survives the sample's removal (#2894).
          baseId: name('oversize result over the declared maxRows → too_large with no data'),
          mode: 'skipped',
          uses: ['menuQuery'],
          run: async () => null, // never called: skipped checks are filtered out of every run
        });
      }
    }
    const { maxEquipment } = spec.limits ?? {};
    const overId = name('one equipment over the declared maxEquipment → too_large with no data');
    if (maxEquipment === undefined && c.equipmentLimit) {
      checks.push({
        id: name('equipmentLimit given but the endpoint declares no maxEquipment'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: async () => 'the case carries equipment limit samples, but the declaration has no limits.maxEquipment to judge them against',
      });
    }
    if (maxEquipment !== undefined && !c.equipmentLimit) {
      checks.push({
        id: name('declares maxEquipment but has no equipmentLimit sample — equipment limit checks not run'),
        baseId: overId,
        mode: 'skipped',
        uses: ['menuQuery'],
        run: async () => null,
      });
    }
    if (maxEquipment !== undefined && c.equipmentLimit) {
      const { atLimit, overLimit, overSelected } = c.equipmentLimit;
      const resolved = (sample: Partial<GlobalContext>) => harness.adapter.menuQuery(baseRequest(harness, { ...c, context: { ...c.context, ...sample } }));
      checks.push({
        id: name('equipment resolved to the declared maxEquipment → ok or empty'),
        mode: 'granted',
        uses: ['menuQuery'],
        run: async () => {
          const r = await resolved(atLimit);
          return isAnswered(r.outcome) ? null : `expected ok or empty for ${maxEquipment} equipment, got ${describeResponse(r)}`;
        },
      });
      const refused = async (sample: Partial<GlobalContext>, count: number) => {
        const r = await resolved(sample);
        const expected = `fixed_equipment_limit: ${count}/${maxEquipment}`;
        if (r.outcome !== 'too_large' || r.message !== expected) return `expected too_large (${expected}), got ${describeResponse(r)}`;
        if (r.data !== null) return 'a too_large answer carries no data';
        return null;
      };
      checks.push({ id: overId, mode: 'granted', uses: ['menuQuery'], run: () => refused(overLimit, maxEquipment + 1) });
      const namedId = name('a named Selection over the declared maxEquipment → too_large even when narrowed within it');
      if (overSelected) {
        checks.push({
          id: namedId,
          mode: 'granted',
          uses: ['menuQuery'],
          run: async () => {
            const named = overSelected.selection?.length ?? 0;
            if (named <= maxEquipment) return `equipmentLimit.overSelected.selection needs more than ${maxEquipment} equipment, has ${named}`;
            return refused(overSelected, named);
          },
        });
      } else if (spec.context.selection === 'apply') {
        checks.push({
          id: name('equipmentLimit has no overSelected sample — named Selection check not run'),
          baseId: namedId,
          mode: 'skipped',
          uses: ['menuQuery'],
          run: async () => null,
        });
      }
    }
    checks.push({
      id: name(`without ${spec.permission} → forbidden`),
      mode: 'permission',
      uses: ['menuQuery'],
      run: () => harness.withoutPermission(spec.permission, expectOutcome(send(base), 'forbidden', 'the endpoint permission is re-checked per request')),
    });
    // A Scope-requiring endpoint sends `context.scopeId` in every request, so each of its checks needs a granted site.
    if (spec.requiresScope) for (const check of checks.slice(caseStart)) check.needsSites = true;
    if (noSample) {
      for (const check of checks.slice(caseStart)) {
        check.mode = 'skipped';
        check.baseId ??= check.id;
        check.id += ' — required Context: no valid sample';
      }
    }
  }

  // Run withdrawal last among the serial permission checks so a stalled request cannot affect their grants.
  return declareGaps(harness, [
    ...checks, ...planPortChecks(harness), ...planActionChecks(harness),
    ...planConditionChecks(harness), ...planSelectionPortChecks(harness), planGrantWithdrawalCheck(harness),
  ]);
}

/**
 * Applies the harness's declared gaps (#674): a check calling an unimplemented method, or needing a site on a server
 * with no site grants, is planned as skipped and says why in its id. A check already skipped for want of a sample
 * still names the unimplemented methods, so the readiness table shows the port gap rather than only a missing sample.
 */
function declareGaps(harness: ServerConformanceHarness, checks: ConformanceCheck[]): ConformanceCheck[] {
  const implemented = harness.implemented ? new Set<PortMethod>(harness.implemented) : null;
  // Injected stores are gated by their samples. The adapter's implemented list only describes adapter members.
  const storeUses = new Set<string>([...SAVED_VIEW_PORT_METHODS, ...SHARE_SNAPSHOT_PORT_METHODS, ...ADDRESS_STATE_PORT_METHODS]);
  for (const check of checks) {
    // Every check declares the ports it calls where it is defined; an untagged one would dodge `implemented`.
    if (!check.uses?.length) throw new Error(`conformance check declares no port methods (uses): ${check.id}`);
    // `restoreNotice` is an optional adapter capability (#3764): a host that omits the member skips its checks even
    // without an `implemented` list (absent = every *required* method). An adapter that resolves its members from the
    // active actor (a Proxy) refuses a probe outside an actor: there the `implemented` list decides, and a host that
    // gives no list is checked again inside the actor at run time (`runServerConformance`).
    let provided: boolean;
    const usesRestore = (check.uses ?? []).includes('restoreNotice');
    if (!usesRestore) provided = true;
    else {
      try {
        provided = typeof harness.adapter.restoreNotice === 'function';
      } catch {
        provided = implemented === null || implemented.has('restoreNotice');
      }
    }
    const omitted = usesRestore && !provided ? ['restoreNotice'] : [];
    const missing = [
      ...new Set([
        ...omitted,
        ...(implemented ? (check.uses ?? []).filter(method => !storeUses.has(method) && !implemented.has(method as PortMethod)) : []),
      ]),
    ];
    if (missing.length > 0) {
      check.mode = 'skipped';
      check.baseId ??= check.id;
      check.id += ` — not implemented: ${missing.join(', ')}`;
    } else if (check.mode !== 'skipped' && harness.siteGrants === false && check.needsSites) {
      check.mode = 'skipped';
      check.baseId ??= check.id;
      check.id += ' — no site grants';
    }
  }
  return checks;
}
