import {
  SHARE_SNAPSHOT_HREF_MAX_BYTES, SHARE_SNAPSHOT_ID_PATTERN, SHARE_SNAPSHOT_TTL_MS,
  type ShareSnapshotInput, type ShareSnapshotIssued, type ShareSnapshotStore,
} from '@ap/contracts';
import type { ConformanceCheck, ServerConformanceHarness } from '../../types';
import { sameJson } from './shared';

export type ShareSnapshotPortSamples = {
  input: ShareSnapshotInput;
  issuer: ShareSnapshotStore;
  other: ShareSnapshotStore;
  admin: ShareSnapshotStore;
  foreign?: ShareSnapshotStore;
  /** Optional clock control. Advance to the given expiry before the kit opens the id. */
  expire?: (expiresAt: number) => void | Promise<void>;
};

export const SHARE_SNAPSHOT_PORT_METHODS = ['issue', 'open', 'revoke'] as const satisfies readonly (keyof ShareSnapshotStore)[];
const unavailable = { ok: false, reason: 'unavailable' } as const;

export function planShareSnapshotChecks(harness: ServerConformanceHarness): ConformanceCheck[] {
  const provided = harness.ports.shareSnapshots;
  if (!provided) return [
    { id: 'shareSnapshots: no sample', mode: 'skipped', uses: SHARE_SNAPSHOT_PORT_METHODS, run: async () => null },
  ];

  const sample = provided;
  const name = (label: string) => 'port · shareSnapshots: ' + label;
  async function withSnapshot(check: (issued: ShareSnapshotIssued) => Promise<string | null>) {
    const issued = await sample.issuer.issue(sample.input);
    return issued.ok ? check(issued.value) : `issue: expected a snapshot, got ${issued.reason}`;
  }
  const expectUnavailable = (result: unknown) => sameJson(result, unavailable) ? null : 'expected only the unavailable envelope';
  const expectStillAvailable = async (id: string) => (await sample.issuer.open(id)).ok ? null : 'the denied revoke changed the snapshot';
  const checks: ConformanceCheck[] = [
    { id: name('same-workspace open returns conditions and epoch times'), mode: 'sequential', uses: ['issue', 'open'], run: () =>
      withSnapshot(async ({ id, expiresAt }) => {
        if (!SHARE_SNAPSHOT_ID_PATTERN.test(id)) return 'issue returned an invalid id';
        const opened = await sample.other.open(id);
        if (!opened.ok) return 'same-workspace open was refused';
        const expected = { ...sample.input, issuedAt: expiresAt - SHARE_SNAPSHOT_TTL_MS, expiresAt };
        return Number.isSafeInteger(expiresAt) && sameJson(opened.value, expected) ? null : 'open returned different conditions or times';
      }) },
    { id: name('unknown id is unavailable'), mode: 'sequential', uses: ['open'], run: async () =>
      expectUnavailable(await sample.other.open('0000000000000000')) },
    { id: name('another workspace cannot open or revoke'), mode: sample.foreign ? 'sequential' : 'skipped', uses: ['issue', 'open', 'revoke'], run: () =>
      withSnapshot(async ({ id }) => {
        const foreign = sample.foreign;
        if (!foreign) return 'foreign workspace sample missing';
        return expectUnavailable(await foreign.open(id)) ?? expectUnavailable(await foreign.revoke(id)) ?? expectStillAvailable(id);
      }) },
    { id: name('another user cannot revoke or distinguish the id'), mode: 'sequential', uses: ['issue', 'revoke', 'open'], run: () =>
      withSnapshot(async ({ id }) => expectUnavailable(await sample.other.revoke(id))
        ?? expectStillAvailable(id)) },
    ...(['issuer', 'admin'] as const).map((actor): ConformanceCheck =>
      ({ id: name(`${actor} can revoke; revoked id is unavailable`), mode: 'sequential', uses: ['issue', 'revoke', 'open'], run: () =>
        withSnapshot(async ({ id }) => {
          const revoked = await sample[actor].revoke(id);
          if (!sameJson(revoked, { ok: true, value: null })) return `${actor} revoke failed`;
          return expectUnavailable(await sample.other.open(id));
        }) })),
    { id: name('invalid href is rejected'), mode: 'sequential', uses: ['issue'], run: async () => {
      const invalidHrefs = [
        'https://example.test/menu?v=1', '//example.test/menu?v=1', '/menu?v=2', '/menu?v=1&v=1', '/menu/%2e%2e/other?v=1',
        '/menu?v=1&tag=raw#fragment', '/menu?v=1&tag=raw\tcontrol', '/menu/%5Cother?v=1',
        '/menu?v=1&tag=' + '한'.repeat(SHARE_SNAPSHOT_HREF_MAX_BYTES / 2),
      ];
      for (const href of invalidHrefs) {
        const result = await sample.issuer.issue({ ...sample.input, href });
        if (result.ok || result.reason !== 'invalid') return 'issue accepted an invalid href or returned a different reason';
      }
      return null;
    } },
    { id: name('text storage cannot round-trip is rejected'), mode: 'sequential', uses: ['issue'], run: async () => {
      const inputs = [
        { ...sample.input, menuId: sample.input.menuId + '\uD800' },
        { ...sample.input, menuId: sample.input.menuId + '\u0000' },
        { ...sample.input, href: sample.input.href + '&tag=\uDC00' },
      ];
      for (const input of inputs) {
        const result = await sample.issuer.issue(input);
        if (result.ok || result.reason !== 'invalid') return 'issue accepted a menu id or href with unpaired surrogates or NUL';
      }
      return null;
    } },
    { id: name('expired id is unavailable'), mode: sample.expire ? 'sequential' : 'skipped', uses: ['issue', 'open'], run: () =>
      withSnapshot(async ({ id, expiresAt }) => {
        await sample.expire?.(expiresAt);
        return expectUnavailable(await sample.other.open(id));
      }) },
  ];
  return checks;
}
