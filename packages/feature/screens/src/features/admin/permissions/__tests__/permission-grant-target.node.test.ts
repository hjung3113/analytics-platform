import { describe, expect, it } from 'vitest';
import type { PermissionGrantOptions } from '@ap/feature-shared';
import { grantTargetOf, grantTargetRefusal } from '../permission-grant-target';

const SYSTEM = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

describe('grantTargetOf: the prefilled direct-grant target from the grants page keys (#3764)', () => {
  it('reads no target when no key is present', () => {
    expect(grantTargetOf({})).toBeNull();
  });

  it.each([
    [{ grantCapability: 'voc.read', grantSystem: SYSTEM }, { capability: 'voc.read', managedSystemId: SYSTEM, scope: null }],
    [{ grantCapability: 'voc.read' }, { capability: 'voc.read', managedSystemId: null, scope: null }],
    [{ grantCapability: 'scope.read', grantSite: 'SITE-B' }, { capability: 'scope.read', managedSystemId: null, scope: { kind: 'site', site: 'SITE-B', room: '' } }],
    [{ grantCapability: 'scope.read', grantSite: 'SITE-B', grantRoom: 'RB4' }, { capability: 'scope.read', managedSystemId: null, scope: { kind: 'site_room', site: 'SITE-B', room: 'RB4' } }],
  ])('reads %o as one target', (search, target) => {
    expect(grantTargetOf(search)).toEqual(target);
  });

  it.each([
    ['a key without the capability', { grantSystem: SYSTEM }],
    ['a room without its site', { grantCapability: 'scope.read', grantRoom: 'RB4' }],
    ['a site with a Managed System', { grantCapability: 'scope.read', grantSite: 'SITE-B', grantSystem: SYSTEM }],
  ])('refuses %s', (_name, search) => {
    expect(grantTargetOf(search)).toBe('invalid');
  });

  it('refuses a key the schema dropped, instead of reading no target', () => {
    expect(grantTargetOf({}, ['grantCapability'])).toBe('invalid');
    expect(grantTargetOf({ grantCapability: 'voc.read' }, ['grantCapability', 'grantSystem'])).toBe('invalid');
  });
});

describe('grantTargetRefusal: the server grant options decide whether the form opens', () => {
  const options = (overrides: Partial<PermissionGrantOptions> = {}): PermissionGrantOptions => ({
    recipient: { id: SYSTEM, display_name: 'admin', role_level: 'admin' },
    self_policy: 'allowed',
    self_approval_required: true,
    candidates: [
      { capability: 'voc.read', managed_system_id: SYSTEM, governance_required: false, preflight: { state: 'available' } },
      { capability: 'scope.read', managed_system_id: null, scope_kinds: ['site', 'site_room'], governance_required: false, preflight: { state: 'available' } },
    ],
    ...overrides,
  } as PermissionGrantOptions);

  it.each([
    { grantCapability: 'scope.read' },
    { grantCapability: 'voc.read', grantSite: 'SITE-B' },
  ])('refuses a well-shaped target with the wrong grant unit: %o', (search) => {
    const target = grantTargetOf(search);
    if (!target || target === 'invalid') throw new Error('Expected a well-shaped grant target');
    expect(grantTargetRefusal(target, options())).toBe('not_candidate');
  });

  it('opens for a candidate of the reader under an allowed self policy', () => {
    expect(grantTargetRefusal({ capability: 'voc.read', managedSystemId: SYSTEM, scope: null }, options())).toBeNull();
    expect(grantTargetRefusal({ capability: 'scope.read', managedSystemId: null, scope: { kind: 'site_room', site: 'SITE-B', room: 'RB4' } }, options())).toBeNull();
  });

  it.each([
    ['an open request to review', { state: 'request_review', request_id: '00000000-0000-4000-8000-000000000009', review_route: '/operations/permission-request-review' }],
    ['a deny to lift', { state: 'deny_lift', deny_ids: ['00000000-0000-4000-8000-000000000008'], lift_route: '/operations/permission-grants?tab=denies' }],
  ] as const)('refuses a candidate whose preflight is %s: the form could not submit', (_name, preflight) => {
    const blocked = options({ candidates: [{ capability: 'voc.read', managed_system_id: SYSTEM, governance_required: false, preflight }] } as Partial<PermissionGrantOptions>);
    expect(grantTargetRefusal({ capability: 'voc.read', managedSystemId: SYSTEM, scope: null }, blocked)).toBe('not_candidate');
  });

  it('refuses when the workspace forbids self approval', () => {
    expect(grantTargetRefusal({ capability: 'voc.read', managedSystemId: SYSTEM, scope: null }, options({ self_policy: 'forbidden' }))).toBe('self_forbidden');
  });

  it.each([
    ['another Managed System', { capability: 'voc.read', managedSystemId: OTHER, scope: null }],
    ['the workspace when only a System is offered', { capability: 'voc.read', managedSystemId: null, scope: null }],
    ['a capability with no candidate', { capability: 'voc.triage', managedSystemId: SYSTEM, scope: null }],
  ] as const)('refuses %s', (_name, target) => {
    expect(grantTargetRefusal(target, options())).toBe('not_candidate');
  });
});
