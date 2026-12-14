import type { WithWireInput } from '../../menu-dispatch/types.js';
import type { ScopeWire } from './mapping-checks.js';

/** Parsers get untrusted values and may only read fields named by their wire contract. */
export type RawActionInput<Input> = Partial<Record<keyof Input, unknown>>;

/** The phantom wire input and the dispatch allow-list travel together on the spec. */
export function actionInput<Input>() {
  return <Key extends keyof Input & string>(
    inputKeys: readonly Key[] & (Exclude<keyof Input, Key> extends never ? unknown : never),
  ): WithWireInput<{ inputKeys: readonly Key[] }, Input> => ({ inputKeys });
}

export type SaveDraftWire = { layoutId: string; document: Record<string, unknown> };
export type PublishRevisionWire = { layoutId: string };
export type PromoteTemplateWire = { layoutId: string; revision: string; templateId: string; name: string };

export type SaveAliasRulesWire = ScopeWire & { document: Record<string, unknown> };
export type SaveTypeDictionaryWire = Omit<SaveAliasRulesWire, 'equipmentId' | 'level'> & {
  level: Exclude<ScopeWire['level'], 'equipment'>;
};
export type PublishMappingWire = {
  equipmentId: string;
  layoutId: string;
  layoutRevision: string;
  windowHash: string;
  effectiveFrom: string;
  expectedMappingHash: string;
};

export type WindowActionWire = { equipmentId: string; windowHash: string };
export type ImportWindowWire = { equipmentId: string; uploadId: string };
