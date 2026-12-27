// #4873: site_room grantScope unit checks (registry, bundle validation, scope policy, department rules).
import { grantScopeFor, isOrdinarilyRequestable } from '@ap/feature-shared/core';
import { describe, expect, it } from 'vitest';

import { validateDeclarationBundle } from '../../menu-dispatch/declarations-file.js';
import {
  createCapabilityRegistry,
  declaredCapabilityProblems,
  PLATFORM_CAPABILITY_REGISTRY,
} from '../capability-registry.js';
import { departmentRuleCapability } from '../department-rule-policy.js';
import { resolveGrantedRooms } from '../check-service.js';
import { parseScopeCatalog } from '../scope-catalog.js';
import { validateSiteScope } from '../site-scope-policy.js';
import { supportedScopeCandidates } from '../supported-scope-policy.js';

const catalog = parseScopeCatalog([
  { site: 'S1', label: 'Site 1', rooms: ['R1', 'R2'] },
  { site: 'S2', label: 'Site 2', rooms: ['R1'] },
]);

const EDIT = 'ext.sample.edit';
const WS_CAP = 'ext.sample.ws';

describe('site_room grantScope meta and boot validation (#4873)', () => {
  it('answers grantScope for platform and declared capabilities', () => {
    expect(grantScopeFor('scope.read')).toBe('site_room');
    expect(PLATFORM_CAPABILITY_REGISTRY.meta('scope.read').grantScope).toBe('site_room');
    expect(PLATFORM_CAPABILITY_REGISTRY.meta('workspace.read').grantScope).toBe('workspace');

    const registry = createCapabilityRegistry([
      { id: EDIT, grantScope: 'site_room' },
      { id: WS_CAP },
    ]);
    expect(registry.meta(EDIT).grantScope).toBe('site_room');
    expect(registry.meta(WS_CAP).grantScope).toBe('workspace');
    expect(registry.isOrdinarilyRequestable(EDIT)).toBe(false);
    expect(registry.isOrdinarilyRequestable(WS_CAP)).toBe(true);
    expect(isOrdinarilyRequestable('scope.read')).toBe(false);
  });

  it.each(['always', 'unless_denied'] as const)(
    'refuses site_room declaration with adminModuleBypass=%s',
    (adminModuleBypass) => {
      const problems = declaredCapabilityProblems([
        { id: EDIT, grantScope: 'site_room', adminModuleBypass },
      ]);
      expect(problems.join('\n')).toMatch(/site_room.*adminModuleBypass|adminModuleBypass.*none/i);
    },
  );

  it('refuses a bundle permission row naming a site_room capability', () => {
    expect(() =>
      validateDeclarationBundle({
        endpoints: [],
        actions: [],
        capabilities: [{ id: EDIT, grantScope: 'site_room' }],
        permissions: [{ permission: 'sample:edit', capability: EDIT }],
        endpointOwners: {},
      }),
    ).toThrow(/site_room|menu permission/i);
  });

  it('enforces site_room vs workspace grant scopes in validateSiteScope and supportedScopeCandidates', async () => {
    const registry = createCapabilityRegistry([
      { id: EDIT, grantScope: 'site_room' },
      { id: WS_CAP },
    ]);

    // site_room accepts site and site_room, refuses managed_system
    expect(() =>
      validateSiteScope(EDIT, { kind: 'site', site: 'S1', room: null }, null, null, null, catalog, '', registry),
    ).not.toThrow();
    expect(() =>
      validateSiteScope(EDIT, { kind: 'site_room', site: 'S1', room: 'R1' }, null, null, null, catalog, '', registry),
    ).not.toThrow();
    expect(() =>
      validateSiteScope(EDIT, { kind: 'managed_system', site: null, room: null }, null, null, null, catalog, '', registry),
    ).toThrow(/site or site_room/i);

    // workspace refuses site and site_room in the server (DB CHECK sees only ext.)
    expect(() =>
      validateSiteScope(WS_CAP, { kind: 'site', site: 'S1', room: null }, null, null, null, catalog, '', registry),
    ).toThrow(/site or site_room/i);
    expect(() =>
      validateSiteScope(WS_CAP, { kind: 'site_room', site: 'S1', room: 'R1' }, null, null, null, catalog, '', registry),
    ).toThrow(/site or site_room/i);

    // supportedScopeCandidates returns [] for site_room and [{ managed_system_id: null }] for workspace
    expect(await supportedScopeCandidates({} as never, '00000000-0000-0000-0000-000000000001', EDIT, registry)).toEqual([]);
    expect(await supportedScopeCandidates({} as never, '00000000-0000-0000-0000-000000000001', WS_CAP, registry)).toEqual([
      { managed_system_id: null },
    ]);
  });

  it('refuses site_room capabilities other than scope.read in department rules', () => {
    const registry = createCapabilityRegistry([
      { id: EDIT, grantScope: 'site_room', sensitive: false },
      { id: WS_CAP, sensitive: false },
    ]);
    expect(departmentRuleCapability('scope.read', registry).error).toBeUndefined();
    expect(departmentRuleCapability(WS_CAP, registry).error).toBeUndefined();
    expect(departmentRuleCapability(EDIT, registry).error).toBeDefined();
  });

  it('honors tokenOnly via tokenDenial in resolveGrantedRooms for a session call', async () => {
    const tokenOnlyRegistry = {
      ...PLATFORM_CAPABILITY_REGISTRY,
      meta: () => ({
        sensitive: false,
        adminModuleBypass: 'none' as const,
        sessionOnly: false,
        tokenOnly: true,
        grantScope: 'site_room' as const,
        declared: false,
      }),
    };
    const rooms = await resolveGrantedRooms(
      {} as never,
      { actor_id: '00000000-0000-0000-0000-000000000002', workspace_id: '00000000-0000-0000-0000-000000000001', role_level: 'admin' },
      'scope.read',
      { catalog, capabilities: tokenOnlyRegistry },
    );
    expect(rooms).toEqual([]);
  });

  it('evaluates the expiry cutoff after actor and deny waits, right before reading grants', async () => {
    const order: string[] = [];
    let selectCount = 0;
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => {
            selectCount += 1;
            const step = selectCount;
            if (step === 1) {
              return {
                limit: async () => {
                  order.push('actor');
                  return [{ id: '00000000-0000-0000-0000-000000000002', role_level: 'developer', actor_type: 'internal_member' }];
                },
              };
            }
            if (step === 2) {
              return {
                limit: async () => {
                  order.push('deny');
                  return [];
                },
              };
            }
            order.push('grants');
            return Promise.resolve([]);
          },
        }),
      }),
    };
    const registry = createCapabilityRegistry([{ id: EDIT, grantScope: 'site_room' }]);
    const rooms = await resolveGrantedRooms(
      fakeDb as never,
      { actor_id: '00000000-0000-0000-0000-000000000002', workspace_id: '00000000-0000-0000-0000-000000000001', role_level: 'developer' },
      EDIT,
      {
        catalog,
        capabilities: registry,
        now: () => {
          order.push('cutoff');
          return new Date('2026-12-27T00:00:00Z');
        },
      },
    );
    expect(rooms).toEqual([]);
    expect(order).toEqual(['actor', 'deny', 'cutoff', 'grants']);
  });
});
