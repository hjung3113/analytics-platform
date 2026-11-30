import {
  addressStateId, ADDRESS_STATE_TTL_MS, SHARE_SNAPSHOT_HREF_MAX_BYTES, type AddressStateStore,
} from '@ap/contracts';
import type { ConformanceCheck } from '../../types';
import { sameJson } from './shared';

export type AddressStatePortSamples = {
  href: string;
  menuId: string;
  writer: AddressStateStore;
  other: AddressStateStore;
  foreign?: AddressStateStore;
  /** Advances the store's test clock by this many milliseconds. */
  advance?: (durationMs: number) => void | Promise<void>;
};

export const ADDRESS_STATE_PORT_METHODS = ['put', 'open'] as const satisfies readonly (keyof AddressStateStore)[];
const gone = { ok: false, reason: 'unavailable' };

export function planAddressStateChecks(sample: AddressStatePortSamples): ConformanceCheck[] {
  const name = (label: string) => 'port · addressStates: ' + label;
  const href = sample.href;
  const id = addressStateId(href);
  const conditions = { ok: true, value: { menuId: sample.menuId, href } };
  const put = () => sample.writer.put(href);
  const open = () => sample.other.open(id);
  const advance = sample.advance;
  return [
    { id: name('put recomputes the id and another member can open it'), mode: 'sequential', uses: ['put', 'open'], run: async () => {
      const stored = await put();
      if (!stored.ok || stored.value.id !== id) return 'put returned an id that differs from SHA-256';
      return sameJson(await open(), conditions) ? null : 'open returned different conditions';
    } },
    { id: name('wrong id is refused'), mode: 'sequential', uses: ['put', 'open'], run: async () => {
      const wrong = (id[0] === '0' ? '1' : '0') + id.slice(1);
      const stored = await sample.writer.put(href, { id: wrong });
      if (stored.ok || stored.reason !== 'invalid') return 'put accepted a mismatched id';
      return sameJson(await sample.other.open(wrong), gone) ? null : 'the refused id was stored';
    } },
    { id: name('UTF-8 byte limit'), mode: 'sequential', uses: ['put'], run: async () => {
      const prefix = href + '&addressStateConformance=';
      const remaining = SHARE_SNAPSHOT_HREF_MAX_BYTES - new TextEncoder().encode(prefix).length;
      const long = prefix + '가'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3);
      const over = await sample.writer.put(long + 'a');
      if (over.ok || over.reason !== 'invalid') return `put accepted more than ${SHARE_SNAPSHOT_HREF_MAX_BYTES} bytes`;
      const stored = await sample.writer.put(long);
      return stored.ok && stored.value.id === addressStateId(long) ? null : 'put refused a valid href at the byte limit';
    } },
    { id: name('foreign workspace is unavailable'), mode: sample.foreign ? 'sequential' : 'skipped', uses: ['put', 'open'], run: async () => {
      if (!(await put()).ok) return 'put refused a valid href';
      return sameJson(await sample.foreign?.open(id), gone) ? null : 'foreign workspace did not return unavailable';
    } },
    { id: name('expires at 400 days without use'), mode: advance ? 'sequential' : 'skipped', uses: ['put', 'open'], run: async () => {
      if (!(await put()).ok) return 'put refused a valid href';
      await advance?.(ADDRESS_STATE_TTL_MS);
      return sameJson(await open(), gone) ? null : 'expired address did not return unavailable';
    } },
    ...(['open', 'put'] as const).map((operation): ConformanceCheck => ({
      id: name(operation + ' extends expiry'), mode: advance ? 'sequential' : 'skipped', uses: ['put', 'open'], run: async () => {
        if (!(await put()).ok) return 'put refused a valid href';
        await advance?.(ADDRESS_STATE_TTL_MS - 1);
        const used = operation === 'put' ? await put() : await open();
        if (!used.ok) return operation + ' refused a live address';
        await advance?.(1);
        return sameJson(await open(), conditions) ? null : operation + ' did not extend expiry';
      },
    })),
  ];
}
