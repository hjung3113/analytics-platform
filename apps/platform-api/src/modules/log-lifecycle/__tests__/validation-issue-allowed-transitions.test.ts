// #3763a: viewer-filtered allowed transitions (`allowedTransitionsFor`) and `validationIssueDetail` projection.
// DB-free: tests the pure domain policy against LEGAL_ISSUE_PAIRS and verifies the endpoint computes viewer rights
// at most once per request (<= 2 capability checks) without touching the database for hidden targets.

import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { EndpointHandlerArgs } from '../../menu-dispatch/types.js';
import type { LogLifecycleDeps } from '../deps.js';
import {
  ISSUE_STATES,
  LEGAL_ISSUE_PAIRS,
  allowedTransitionsFor,
  transitionRequirements,
  type IssueState,
  type ViewerTransitionRights,
} from '../domain/validation-issue-states.js';
import { validationIssueEndpoints } from '../validation-issue-endpoints.js';

const ISSUE_ID = '00000000-0000-4000-8000-000000000001';
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
const ROUND_ID = '00000000-0000-4000-8000-000000000003';
const ACTOR = {
  actor_id: '00000000-0000-4000-8000-000000000004',
  workspace_id: '00000000-0000-4000-8000-000000000005',
  role_level: 'developer' as const,
};

const rights = ({
  triage,
  gateDecide,
  isHuman,
}: {
  triage: boolean;
  gateDecide: boolean;
  isHuman: boolean;
}): ViewerTransitionRights => ({
  capabilities: {
    'lifecycle.issue.triage': triage,
    'lifecycle.gate.decide': gateDecide,
  },
  isHuman,
});

describe('allowedTransitionsFor (pure policy)', () => {
  it.each(ISSUE_STATES)('returns [] for %s when viewer lacks lifecycle.issue.triage', (state) => {
    const seq = state === 'reported' ? 0 : 1;
    expect(allowedTransitionsFor(state, seq, rights({ triage: false, gateDecide: true, isHuman: true }))).toEqual([]);
    expect(allowedTransitionsFor(state, seq, rights({ triage: false, gateDecide: false, isHuman: true }))).toEqual([]);
  });

  it.each(ISSUE_STATES)(
    'returns every legal pair with transitionRequirements for %s when viewer holds triage + Gate and is human',
    (state) => {
      const seq = state === 'reported' ? 0 : 1;
      const expected = LEGAL_ISSUE_PAIRS[state].map((toState) => ({
        toState,
        requirements: transitionRequirements(state, toState, seq + 1),
      }));
      expect(allowedTransitionsFor(state, seq, rights({ triage: true, gateDecide: true, isHuman: true }))).toEqual(
        expected,
      );
    },
  );

  it.each(ISSUE_STATES)(
    'omits waived for %s when viewer holds triage without lifecycle.gate.decide',
    (state) => {
      const seq = state === 'reported' ? 0 : 1;
      const expected = LEGAL_ISSUE_PAIRS[state]
        .filter((toState) => toState !== 'waived')
        .map((toState) => ({
          toState,
          requirements: transitionRequirements(state, toState, seq + 1),
        }));
      const actual = allowedTransitionsFor(state, seq, rights({ triage: true, gateDecide: false, isHuman: true }));
      expect(actual).toEqual(expected);
      expect(actual.map((t) => t.toState)).not.toContain('waived');
    },
  );

  it.each(ISSUE_STATES)(
    'omits waived for %s when actor is non-human even with both triage and Gate rights',
    (state) => {
      const seq = state === 'reported' ? 0 : 1;
      const expected = LEGAL_ISSUE_PAIRS[state]
        .filter((toState) => toState !== 'waived')
        .map((toState) => ({
          toState,
          requirements: transitionRequirements(state, toState, seq + 1),
        }));
      const actual = allowedTransitionsFor(state, seq, rights({ triage: true, gateDecide: true, isHuman: false }));
      expect(actual).toEqual(expected);
      expect(actual.map((t) => t.toState)).not.toContain('waived');
    },
  );

  it('computes seq + 1 requirements: first transition reported -> investigating has optional reason, later ones require reason', () => {
    const fromReported = allowedTransitionsFor(
      'reported',
      0,
      rights({ triage: true, gateDecide: false, isHuman: true }),
    );
    expect(fromReported).toEqual([
      {
        toState: 'investigating',
        requirements: {
          reason: 'optional',
          assigneeActorId: 'required',
          basisCommentId: 'optional',
          occurrenceId: 'forbidden',
          duplicateOfIssueId: 'forbidden',
        },
      },
      {
        toState: 'dismissed',
        requirements: {
          reason: 'required',
          assigneeActorId: 'optional',
          basisCommentId: 'optional',
          occurrenceId: 'forbidden',
          duplicateOfIssueId: 'optional',
        },
      },
    ]);

    const fromFixRequested = allowedTransitionsFor(
      'fix_requested',
      2,
      rights({ triage: true, gateDecide: true, isHuman: true }),
    );
    const fixVerified = fromFixRequested.find((t) => t.toState === 'fix_verified');
    expect(fixVerified?.requirements).toEqual({
      reason: 'required',
      assigneeActorId: 'required',
      basisCommentId: 'optional',
      occurrenceId: 'required',
      duplicateOfIssueId: 'forbidden',
    });
    const waived = fromFixRequested.find((t) => t.toState === 'waived');
    expect(waived?.requirements).toEqual({
      reason: 'required',
      assigneeActorId: 'required',
      basisCommentId: 'required',
      occurrenceId: 'forbidden',
      duplicateOfIssueId: 'forbidden',
    });
  });
});

describe('validationIssueDetail endpoint projection (displayNo, stateVersion, allowedTransitions)', () => {
  const trap = (what: string) =>
    new Proxy({}, { get(_t, key) { throw new Error(`${what}.${String(key)} touched`); } }) as never;

  function setupEndpoint(opts: {
    state: IssueState;
    seq: number;
    displayNo?: number;
    heldCapabilities: readonly string[];
    actorType: string;
    hideOnOccurrences?: boolean;
    hideAfterRights?: boolean;
  }) {
    const askedCapabilities: string[] = [];
    const events: string[] = [];
    let actorLookups = 0;
    let executeCall = 0;

    const checkService = {
      checkCapability: async (_actor: unknown, capability: string) => {
        askedCapabilities.push(capability);
        events.push(`capability:${capability}`);
        return opts.heldCapabilities.includes(capability)
          ? { allow: true, via: 'direct_grant' }
          : { allow: false, reason: 'no_grant', requestable: null };
      },
    };

    const db = {
      execute: async () => {
        executeCall += 1;
        // 1: readIssueDetail main row
        if (executeCall === 1) {
          return {
            rows: [
              {
                id: ISSUE_ID,
                displayNo: opts.displayNo ?? 7,
                projectId: PROJECT_ID,
                firstRoundId: ROUND_ID,
                title: 'Synthetic issue',
                body: 'Synthetic body',
                expected: null,
                actual: null,
                repro: null,
                reporterActorId: ACTOR.actor_id,
                createdAt: '2026-12-07T00:00:00Z',
              },
            ],
          };
        }
        // 2: corrections
        if (executeCall === 2) return { rows: [] };
        // 3: lastTransition
        if (executeCall === 3) {
          return {
            rows:
              opts.seq > 0
                ? [
                    {
                      id: ISSUE_ID,
                      seq: opts.seq,
                      fromState: 'reported',
                      toState: opts.state,
                      reason: 'r',
                      assigneeActorId: ACTOR.actor_id,
                      basisCommentId: null,
                      occurrenceId: null,
                      duplicateOfIssueId: null,
                      actorId: ACTOR.actor_id,
                      createdAt: '2026-12-07T00:01:00Z',
                    },
                  ]
                : [],
          };
        }
        // 4: detail visibility recheck
        if (executeCall === 4) return { rows: [{ id: ISSUE_ID }] };
        // 5: occurrences discussionVisible check
        if (executeCall === 5) return { rows: opts.hideOnOccurrences ? [] : [{ id: ISSUE_ID }] };
        // 6: clock_timestamp snapshot for occurrences page
        if (executeCall === 6) return { rows: [{ snapshot: '2026-12-07T00:02:00Z' }] };
        // 7: readIssueOccurrences rows
        if (executeCall === 7) return { rows: [] };
        // 8: final discussionVisible recheck after transition-rights lookups
        if (executeCall === 8) {
          events.push('postRightsVisibility');
          return { rows: opts.hideAfterRights ? [] : [{ id: ISSUE_ID }] };
        }
        throw new Error(`unexpected execute call #${executeCall}`);
      },
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              actorLookups += 1;
              events.push('actorLookup');
              return [{ type: opts.actorType }];
            },
          }),
        }),
      }),
    };

    const deps: LogLifecycleDeps = {
      db: db as never,
      checkService: checkService as never,
      knowledgeLookup: trap('knowledgeLookup'),
      entityLinks: trap('entityLinks'),
      ruleCoverage: trap('ruleCoverage'),
    };
    const detailEndpoint = validationIssueEndpoints(deps).find(
      (e) => e.spec.id === 'logLifecycle.validationIssueDetail',
    );
    if (!detailEndpoint) throw new Error('validationIssueDetail endpoint not declared');
    const args: EndpointHandlerArgs = {
      actor: ACTOR,
      scopes: [],
      params: { issueId: ISSUE_ID },
      context: {},
      correlationId: 'corr-1',
      sessionVersion: () => Promise.resolve('v1'),
    };
    return {
      run: () => detailEndpoint.handle(args),
      askedCapabilities,
      events,
      getActorLookups: () => actorLookups,
    };
  }

  it('returns displayNo, stateVersion, and all targets including waived for human triage+Gate holder in <= 2 checks', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 2,
      displayNo: 12,
      heldCapabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'],
      actorType: 'internal_member',
    });
    const res = await h.run();
    expect(res.outcome).toBe('ok');
    expect(res.data).toMatchObject({
      displayNo: 12,
      state: 'investigating',
      stateVersion: '2',
      allowedTransitions: [
        {
          toState: 'fix_requested',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'optional',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
        {
          toState: 'vendor_inquiry',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'optional',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
        {
          toState: 'on_hold',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'required',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
        {
          toState: 'by_design',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'optional',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
        {
          toState: 'waived',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'required',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
        {
          toState: 'dismissed',
          requirements: {
            reason: 'required',
            assigneeActorId: 'required',
            basisCommentId: 'optional',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'optional',
          },
        },
      ],
    });
    expect(h.askedCapabilities).toEqual(['lifecycle.issue.triage', 'lifecycle.gate.decide']);
    expect(h.getActorLookups()).toBe(1);
    expect(h.events).toEqual([
      'capability:lifecycle.issue.triage',
      'capability:lifecycle.gate.decide',
      'actorLookup',
      'postRightsVisibility',
    ]);
  });

  it('returns [] and makes only 1 capability check when viewer has no triage', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 1,
      heldCapabilities: ['lifecycle.gate.decide'],
      actorType: 'internal_member',
    });
    const res = await h.run();
    expect(res).toMatchObject({
      outcome: 'ok',
      data: { stateVersion: '1', allowedTransitions: [] },
    });
    expect(h.askedCapabilities).toEqual(['lifecycle.issue.triage']);
    expect(h.getActorLookups()).toBe(0);
  });

  it('drops waived and skips actor lookup when viewer has triage without Gate right', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 1,
      heldCapabilities: ['lifecycle.issue.triage'],
      actorType: 'internal_member',
    });
    const res = await h.run();
    const data = res.data as { stateVersion: string; allowedTransitions: { toState: string }[] };
    expect(data.stateVersion).toBe('1');
    expect(data.allowedTransitions.map((t) => t.toState)).toEqual([
      'fix_requested',
      'vendor_inquiry',
      'on_hold',
      'by_design',
      'dismissed',
    ]);
    expect(h.askedCapabilities).toEqual(['lifecycle.issue.triage', 'lifecycle.gate.decide']);
    expect(h.getActorLookups()).toBe(0);
  });

  it('drops waived for non-human actor holding both triage and Gate rights', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 1,
      heldCapabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'],
      actorType: 'system',
    });
    const res = await h.run();
    const data = res.data as { allowedTransitions: { toState: string }[] };
    expect(data.allowedTransitions.map((t) => t.toState)).toEqual([
      'fix_requested',
      'vendor_inquiry',
      'on_hold',
      'by_design',
      'dismissed',
    ]);
    expect(h.askedCapabilities).toEqual(['lifecycle.issue.triage', 'lifecycle.gate.decide']);
    expect(h.getActorLookups()).toBe(1);
  });

  it('makes 0 capability checks for terminal states and returns stateVersion "0" for reported', async () => {
    const terminal = setupEndpoint({
      state: 'by_design',
      seq: 3,
      heldCapabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'],
      actorType: 'internal_member',
    });
    expect(await terminal.run()).toMatchObject({
      outcome: 'ok',
      data: { stateVersion: '3', allowedTransitions: [] },
    });
    expect(terminal.askedCapabilities).toEqual([]);
    expect(terminal.getActorLookups()).toBe(0);

    const fresh = setupEndpoint({
      state: 'reported',
      seq: 0,
      heldCapabilities: ['lifecycle.issue.triage'],
      actorType: 'internal_member',
    });
    expect(await fresh.run()).toMatchObject({
      outcome: 'ok',
      data: {
        state: 'reported',
        stateVersion: '0',
        allowedTransitions: [
          {
            toState: 'investigating',
            requirements: {
              reason: 'optional',
              assigneeActorId: 'required',
              basisCommentId: 'optional',
              occurrenceId: 'forbidden',
              duplicateOfIssueId: 'forbidden',
            },
          },
          {
            toState: 'dismissed',
            requirements: {
              reason: 'required',
              assigneeActorId: 'optional',
              basisCommentId: 'optional',
              occurrenceId: 'forbidden',
              duplicateOfIssueId: 'optional',
            },
          },
        ],
      },
    });
    expect(fresh.askedCapabilities).toEqual(['lifecycle.issue.triage']);
  });

  it('returns null without checking transition rights when visibility is revoked before occurrences', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 1,
      heldCapabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'],
      actorType: 'internal_member',
      hideOnOccurrences: true,
    });
    expect(await h.run()).toEqual({ outcome: 'ok', data: null });
    expect(h.askedCapabilities).toEqual([]);
    expect(h.getActorLookups()).toBe(0);
    expect(h.events).toEqual([]);
  });

  it('re-checks object visibility after transition-rights lookups and returns null when revoked during the wait', async () => {
    const h = setupEndpoint({
      state: 'investigating',
      seq: 1,
      heldCapabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'],
      actorType: 'internal_member',
      hideAfterRights: true,
    });
    expect(await h.run()).toEqual({ outcome: 'ok', data: null });
    expect(h.events).toEqual([
      'capability:lifecycle.issue.triage',
      'capability:lifecycle.gate.decide',
      'actorLookup',
      'postRightsVisibility',
    ]);
  });
});

describe('migration 0151 additive invariants (ADR-0177)', () => {
  const dir = new URL('../../../../migrations/', import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith('_validation_issue_number.sql'));

  it('contains no UPDATE on validation_issue, no SET NOT NULL, and no SECURITY DEFINER', () => {
    expect(file).toBeDefined();
    const sql = readFileSync(new URL(file as string, dir), 'utf8');
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/\bupdate\s+("log_lifecycle"\.|log_lifecycle\.)?"?validation_issue"?\b/i);
    expect(code).not.toMatch(/\bset\s+not\s+null\b/i);
    expect(code).not.toMatch(/\bsecurity\s+definer\b/i);
    expect(code).toMatch(/row_number\(\)\s+over\s*\(\s*partition\s+by\s+workspace_id\s+order\s+by\s+created_at\s*,\s*id\s*\)/i);
  });
});
