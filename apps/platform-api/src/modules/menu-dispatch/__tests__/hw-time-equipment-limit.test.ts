import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { stubCheckService } from '../../../test-support/platform-route-stubs.js';
import { menuSnapshot } from '../../../test-support/menu-snapshot.js';
import { type MenuDeclarationSnapshot } from '../menu-snapshot.js';
import { declaredContribution } from '../declared-endpoints.js';
import { createMenuDispatchRegistry } from '../registry.js';
import { judgeQueryShape, runQuery } from '../query.js';

type SnapshotEndpoint = MenuDeclarationSnapshot['endpoints'][number];

const SNAPSHOT_ENDPOINTS = JSON.parse(
  readFileSync(new URL('../../../../../../packages/sdk/contract-schemas/endpoints.json', import.meta.url), 'utf8'),
) as SnapshotEndpoint[];

const HW_TIME_OVERVIEW_CAPPED = [
  { id: 'hwTime.matrix', params: { moduleType: 'PM' } },
  { id: 'hwTime.motionStats', params: { moduleType: 'PM', drillModule: 'PM1' } },
  { id: 'hwTime.runs', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' } },
  { id: 'hwTime.distribution', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' } },
  { id: 'hwTime.runRows', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck', page: 0, pageSize: 25, sorting: [] } },
  { id: 'hwTime.motionDays', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' } },
  { id: 'hwTime.equipmentDays', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' } },
] as const;

const HW_TIME_UNCAPPED = [
  'hwTime.levelRows',
  'hwTime.trend',
  'hwTime.tableRows',
  'hwTime.exportRows',
  'hwTime.hierarchy',
  'hwTime.boundHistory',
] as const;

const hwTimeSnapshotEndpoints = SNAPSHOT_ENDPOINTS.filter((entry) => entry.menuId === 'hw-time');
const actor = { actor_id: 'syn-actor', workspace_id: 'syn-workspace', role_level: 'user' as const };
const scopes = [{ site: 'MEM', rooms: ['PHOTO'] }];
const timeDomainAssertions = [{ site: 'MEM', timeDomainId: 'KR-WALL', validFrom: '2026-01-01T00:00:00', validTo: '2027-01-01T00:00:00' }];

describe('core menu-dispatch enforces HW Time overview maxEquipment: 64 (#4057)', () => {
  it('snapshot endpoints.json declares limits.maxEquipment: 64 on the overview endpoints only', () => {
    const byId = new Map(hwTimeSnapshotEndpoints.map((entry) => [entry.id, entry]));
    expect(HW_TIME_OVERVIEW_CAPPED.map(({ id }) => id).sort()).toEqual(
      hwTimeSnapshotEndpoints.filter(entry => entry.limits?.maxEquipment === 64).map(entry => entry.id).sort(),
    );
    for (const { id } of HW_TIME_OVERVIEW_CAPPED) {
      expect(byId.get(id)?.limits).toEqual({ maxEquipment: 64 });
    }
    for (const id of HW_TIME_UNCAPPED) {
      expect(byId.get(id)?.limits?.maxEquipment).toBeUndefined();
    }
  });

  it.each(HW_TIME_OVERVIEW_CAPPED)(
    '$id forwards 64 named equipment with limits.maxEquipment: 64 and refuses 65 as 65/64',
    async ({ id, params }) => {
      const snapshot = menuSnapshot({
        menus: [{
          id: 'hw-time',
          space: 'mars',
          permission: 'analytics:view',
          requiresScope: true,
          context: { time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' },
        }],
        permissions: ['analytics:view'],
        endpoints: hwTimeSnapshotEndpoints,
        actions: [],
      });
      const forward = vi.fn(async () => ({ outcome: 'ok' as const, data: [], assessments: [], trust: null }));
      const bundle = {
        endpoints: hwTimeSnapshotEndpoints.map((entry) => ({ id: entry.id })),
        actions: [],
        permissions: [{ permission: 'analytics:view', capability: 'workspace.read' }],
        endpointOwners: Object.fromEntries(hwTimeSnapshotEndpoints.map((entry) => [entry.id, `/upstream/hw-time/${entry.id}`])),
      };
      const contribution = declaredContribution({
        bundle,
        snapshot,
        checkService: stubCheckService(true),
        forwarder: { forward },
      });
      const registry = createMenuDispatchRegistry([contribution], {
        scopeResolver: { resolve: async () => scopes },
        timeDomainAssertions,
      });

      const send = (selection: string[]) => {
        const shape = judgeQueryShape({
          endpoint: id,
          context: {
            scopeId: 'MEM',
            from: '2026-09-25T09:00:00',
            to: '2026-09-26T09:00:00',
            roomNames: ['PHOTO'],
            lineNames: null,
            prcGroups: null,
            condition: null,
            membershipBasis: null,
            selection,
          },
          params,
        }, registry);
        if (!shape.ok) throw new Error(shape.message);
        return runQuery(shape, actor, 'hw-time-limit-cid');
      };

      const selection64 = Array.from({ length: 64 }, (_, index) => `EQ${String(index + 1).padStart(4, '0')}`);
      await expect(send(selection64)).resolves.toMatchObject({ outcome: 'ok' });
      expect(forward).toHaveBeenCalledTimes(1);
      expect(forward).toHaveBeenCalledWith(expect.objectContaining({
        endpointId: id,
        limits: { maxEquipment: 64 },
      }));

      const selection65 = [...selection64, 'EQ0065'];
      await expect(send(selection65)).resolves.toMatchObject({
        outcome: 'too_large',
        data: null,
        message: 'fixed_equipment_limit: 65/64',
      });
      expect(forward).toHaveBeenCalledTimes(1);
    },
  );
});

// #4764: a saved view keeps its equipment after the person lost the room it is in; the server refuses, and answers nothing that could be read as «no match».
describe('a saved HW Time view opened after its room was taken from the person', () => {
  const ids = [{ id: 'hwTime.hierarchy', params: {} }, ...HW_TIME_OVERVIEW_CAPPED];
  const open = async (id: string, params: object, rooms: string[]) => {
    const snapshot = menuSnapshot({
      menus: [{ id: 'hw-time', space: 'mars', permission: 'analytics:view', requiresScope: true,
        context: { time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' } }],
      permissions: ['analytics:view'], endpoints: hwTimeSnapshotEndpoints, actions: [],
    });
    const forward = vi.fn(async () => ({ outcome: 'ok' as const, data: [], assessments: [], trust: null }));
    const registry = createMenuDispatchRegistry([declaredContribution({
      bundle: {
        endpoints: hwTimeSnapshotEndpoints.map(entry => ({ id: entry.id })), actions: [],
        permissions: [{ permission: 'analytics:view', capability: 'workspace.read' }],
        endpointOwners: Object.fromEntries(hwTimeSnapshotEndpoints.map(entry => [entry.id, `/upstream/hw-time/${entry.id}`])),
      },
      snapshot, checkService: stubCheckService(true), forwarder: { forward },
    })], { scopeResolver: { resolve: async () => [{ site: 'MEM', rooms }] }, timeDomainAssertions });
    const shape = judgeQueryShape({ endpoint: id, params, context: {
      scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'],
      lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: ['PHOTO0105'],
    } }, registry);
    if (!shape.ok) throw new Error(shape.message);
    return { answer: await runQuery(shape, actor, 'hw-time-room-cid'), forward };
  };

  it.each(ids)('$id is forbidden and never forwarded without the room, and answered with it', async ({ id, params }) => {
    const refused = await open(id, params, ['ETCH']);
    expect(refused.answer).toMatchObject({ outcome: 'forbidden', data: null });
    expect(refused.forward).not.toHaveBeenCalled();
    expect((await open(id, params, ['PHOTO'])).answer).toMatchObject({ outcome: 'ok' });
  });
});
