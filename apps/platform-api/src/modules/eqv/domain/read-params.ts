// Param contracts for the typed eqv reads: plain phantom wire types, checked key lists, and the existing hand parsers.
import type { WithWireInput } from '../../menu-dispatch/types.js';
import { isLayoutId, REVISION_PATTERN } from './layout-checks.js';
import { isEquipmentId, parseScope, type ScopeLevel } from './mapping-checks.js';
import { isWindowHex } from './window-checks.js';

type Fail = { ok: false; message: string };
const fail = (message: string): Fail => ({ ok: false, message });

type ReadParams<Key extends string, Value> = {
  keys: readonly Key[];
  parse: (params: Record<string, unknown>) => { ok: true; value: Value } | Fail;
};

/** Check the key list against the phantom wire type and return the original parser unchanged. */
function readParams<Input>() {
  return <Key extends keyof Input & string, Value>(
    contract: ReadParams<Key, Value> & (Exclude<keyof Input, Key> extends never ? unknown : never),
  ): WithWireInput<ReadParams<Key, Value>, Input> => contract;
}

type NoParamsWire = Record<never, never>;
type LayoutIdWire = { layoutId: string };
type LayoutRevisionWire = { layoutId: string; revision: string };
type TemplateIdWire = { templateId: string };
type AliasRulesWire = { level: ScopeLevel; vendorId?: string; modelId?: string; equipmentId?: string };
type TypeDictionaryWire = { level: Exclude<ScopeLevel, 'equipment'>; vendorId?: string; modelId?: string };
type EquipmentWire = { equipmentId: string };
type MappingVersionWire = { equipmentId: string; hash: string };
type BaselineInventoryWire = { equipmentId: string; mappingHash: string };
type ObservedInventoryWire = { equipmentId: string; windowHash: string };

export const noParams = readParams<NoParamsWire>()({
  keys: [],
  parse: () => ({ ok: true, value: {} }),
});

export const layoutIdParams = readParams<LayoutIdWire>()({
  keys: ['layoutId'],
  parse: (p) => (isLayoutId(p.layoutId) ? { ok: true, value: { layoutId: p.layoutId } } : fail('layoutId must be a layout id')),
});

export const layoutRevisionParams = readParams<LayoutRevisionWire>()({
  keys: ['layoutId', 'revision'],
  parse: (p) => {
    if (!isLayoutId(p.layoutId)) return fail('layoutId must be a layout id');
    if (typeof p.revision !== 'string' || !REVISION_PATTERN.test(p.revision)) return fail('revision must be sha256:<64 hex>');
    return { ok: true, value: { layoutId: p.layoutId, revision: p.revision } };
  },
});

export const templateIdParams = readParams<TemplateIdWire>()({
  keys: ['templateId'],
  parse: (p) => (isLayoutId(p.templateId) ? { ok: true, value: { templateId: p.templateId } } : fail('templateId must be a template id')),
});

export const aliasRulesParams = readParams<AliasRulesWire>()({
  keys: ['level', 'vendorId', 'modelId', 'equipmentId'],
  parse: (p) => {
    const parsed = parseScope(p, true);
    return parsed.ok
      ? { ok: true, value: parsed.scope }
      : fail(`${parsed.errors[0]?.path.join('.') ?? 'scope'} is not a valid scope field`);
  },
});

export const typeDictionaryParams = readParams<TypeDictionaryWire>()({
  keys: ['level', 'vendorId', 'modelId'],
  parse: (p) => {
    const parsed = parseScope(p, false);
    return parsed.ok
      ? { ok: true, value: parsed.scope }
      : fail(`${parsed.errors[0]?.path.join('.') ?? 'scope'} is not a valid scope field`);
  },
});

export const equipmentParams = readParams<EquipmentWire>()({
  keys: ['equipmentId'],
  parse: (p) => (isEquipmentId(p.equipmentId) ? { ok: true, value: { equipmentId: p.equipmentId } } : fail('equipmentId must be an equipment id')),
});

export const mappingVersionParams = readParams<MappingVersionWire>()({
  keys: ['equipmentId', 'hash'],
  parse: (p) => {
    if (!isEquipmentId(p.equipmentId)) return fail('equipmentId must be an equipment id');
    if (typeof p.hash !== 'string' || !REVISION_PATTERN.test(p.hash)) return fail('hash must be sha256:<64 hex>');
    return { ok: true, value: { equipmentId: p.equipmentId, hash: p.hash } };
  },
});

export const baselineInventoryParams = readParams<BaselineInventoryWire>()({
  keys: ['equipmentId', 'mappingHash'],
  parse: (p) => {
    if (!isEquipmentId(p.equipmentId)) return fail('equipmentId must be an equipment id');
    if (typeof p.mappingHash !== 'string' || !REVISION_PATTERN.test(p.mappingHash)) return fail('mappingHash must be sha256:<64 hex>');
    return { ok: true, value: { equipmentId: p.equipmentId, mappingHash: p.mappingHash } };
  },
});

export const observedInventoryParams = readParams<ObservedInventoryWire>()({
  keys: ['equipmentId', 'windowHash'],
  parse: (p) => {
    if (!isEquipmentId(p.equipmentId)) return fail('equipmentId must be an equipment id');
    if (!isWindowHex(p.windowHash)) return fail('windowHash must be 64 hex digits');
    return { ok: true, value: { equipmentId: p.equipmentId, windowHash: p.windowHash } };
  },
});
