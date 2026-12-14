import { describe, expect, expectTypeOf, it } from 'vitest';
import { maskChanges, maskItem } from '../scope-mask.js';

const grants = [{ site: 'A', rooms: ['ROOM'] }];
const target = { kind: 'equipment', externalKey: 'PRIVATE-EQ', displayName: 'PRIVATE-NAME' };
const origin = (scopeId: string) => ({ menuId: 'cycle-time', context: { scopeId, selection: ['PRIVATE-EQ'] } });
const link = (site: string) => `/mars/cycle-time?scopeId=${site}&selection=PRIVATE-EQ`;

describe('historical Scope projection', () => {
  it('recurses through arbitrary event keys and arrays without changing stored payloads', () => {
    const changes = { extra: [{ snapshot: { origin: origin('B'), targets: [target], effectCompareLink: link('B'), effect: { compareLink: link('B'), note: 'keep note' } } }] };
    const stored = structuredClone(changes);
    expect(maskChanges(changes, grants)).toEqual({ extra: [{ snapshot: {
      restricted: true, origin: { menuId: 'cycle-time', context: {}, restricted: true },
      targets: [{ kind: 'equipment', externalKey: '', displayName: '' }],
      effectCompareLink: null, effect: { compareLink: null, note: 'keep note' },
    } }] });
    expect(changes).toEqual(stored);
  });

  it('uses each before/after Site and validates nested comparison links against their own Site', () => {
    const changes = { before: { origin: origin('B'), targets: [target] }, after: {
      origin: origin('A'), targets: [target], effect: { compareLink: link('A'), note: 'keep note' },
      extra: [{ effectCompareLink: link('B') }],
    } };
    expect(maskChanges(changes, grants)).toMatchObject({
      before: { restricted: true, targets: [{ externalKey: '', displayName: '' }] },
      after: { origin: origin('A'), targets: [target], effect: { compareLink: link('A'), note: 'keep note' }, extra: [{ effectCompareLink: null }] },
    });
  });

  it('does not let a granted outer origin authorize partial before/after snapshots', () => {
    expect(maskChanges({ origin: origin('A'), before: { targets: [target] }, after: { effect: { compareLink: link('A'), result: 'effective' } } }, grants)).toMatchObject({
      before: { restricted: true, targets: [{ externalKey: '', displayName: '' }] },
      after: { restricted: true, effect: { compareLink: null, result: 'effective' } },
    });
  });
});

describe('item Scope projection', () => {
  it('preserves caller-only row fields on both visible and restricted mask branches', () => {
    const row = (site: string) => ({
      id: '33333333-3333-4333-8333-333333333333',
      itemNo: 1,
      problem: 'p',
      action: null,
      actionDate: null,
      status: 'open' as const,
      assignee: null,
      quest: null,
      origin: origin(site),
      effectResult: null,
      effectNote: null,
      effectCompareLink: null,
      dropReason: null,
      targets: [{ ...target, kind: 'equipment' as const }],
      version: '1',
      createdBy: '11111111-1111-4111-8111-111111111111',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedBy: '11111111-1111-4111-8111-111111111111',
      updatedAt: '2026-01-01T00:00:00.000Z',
      extraListOnly: 1,
    });

    const visible = maskItem(row('A'), grants);
    const restricted = maskItem(row('B'), grants);

    type VisibleBranch = Exclude<typeof visible, { restricted: true }>;
    type RestrictedBranch = Extract<typeof restricted, { restricted: true }>;
    expectTypeOf<VisibleBranch['extraListOnly']>().toEqualTypeOf<number>();
    expectTypeOf<RestrictedBranch['extraListOnly']>().toEqualTypeOf<number>();

    expect(visible.extraListOnly).toBe(1);
    expect('restricted' in visible).toBe(false);
    expect(restricted.extraListOnly).toBe(1);
    expect(restricted).toMatchObject({ restricted: true, targets: [{ externalKey: '', displayName: '' }] });
  });
});
