// Equipment visualization (`eqv`) audit detail schemas (#1645, ADR-0135). Ids, versions and Revision hashes only: never a Layout or
// Template document, a name or any text of it. The subject id is the row uuid (`core.audit_log.subject_id` is a uuid): the draft's uuid
// never changes across saves. Registered into AUDIT_EVENT_DETAIL_SCHEMAS by audit-events.ts.

import { ALIAS_RULE_LEVELS, SAMPLE_WINDOW_STATES, TYPE_DICTIONARY_LEVELS } from '../enums/eqv.js';
import { z } from 'zod';

export const EQV_AUDIT_EVENT_TYPES = [
  'eqv.layout.draft_created',
  'eqv.layout.draft_saved',
  'eqv.layout.revision_published',
  'eqv.template.promoted',
  'eqv.alias_rules.created',
  'eqv.alias_rules.saved',
  'eqv.type_dictionary.created',
  'eqv.type_dictionary.saved',
  'eqv.mapping.published',
  'eqv.sample_window.imported',
  'eqv.sample_window.replaced',
  'eqv.sample_window.retired',
  'eqv.equipment.registered',
] as const;

export const EQV_SUBJECT_TYPES = [
  'eqv_layout',
  'eqv_layout_revision',
  'eqv_template',
  'eqv_alias_rules',
  'eqv_type_dictionary',
  'eqv_binding',
  'eqv_sample_window',
  'eqv_equipment',
] as const;

const LAYOUT_ID = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const REVISION = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const eqvDraftDetailSchema = z.object({ layoutId: LAYOUT_ID, version: z.number().int().min(1) }).strict();
export const eqvRevisionPublishedDetailSchema = z
  .object({ layoutId: LAYOUT_ID, revision: REVISION, draftVersion: z.number().int().min(1) })
  .strict();
export const eqvTemplatePromotedDetailSchema = z
  .object({ templateId: LAYOUT_ID, layoutId: LAYOUT_ID, revision: REVISION })
  .strict();

// Onboarding (#1658, ADR-0139): scope ids, versions, hashes and the Binding's wall-clock only. Never a rule, a dictionary entry or an Inventory.
const UUID = z.string().uuid();
const WALL_CLOCK = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/);
// Copy of @ap/contracts `src/values/equipment-id.ts` (boundary rule 11: @ap/feature-shared may import only types from @ap/contracts); pinned by `src/audit/__tests__/eqv-equipment-id.test.ts` and `apps/platform-api/src/modules/eqv/__tests__/equipment-id-drift.test.ts`.
export const EQV_AUDIT_EQUIPMENT_ID_MAX = 10;
export const EQV_AUDIT_EQUIPMENT_ID_PATTERN = /^[A-Za-z0-9]{1,10}$/;
const EQUIPMENT_ID = z.string().min(1).max(EQV_AUDIT_EQUIPMENT_ID_MAX).regex(EQV_AUDIT_EQUIPMENT_ID_PATTERN);
export const eqvAliasRulesDetailSchema = z
  .object({
    level: z.enum(ALIAS_RULE_LEVELS),
    vendorId: UUID.optional(),
    modelId: UUID.optional(),
    equipmentId: EQUIPMENT_ID.optional(),
    version: z.number().int().min(1),
  })
  .strict();
export const eqvTypeDictionaryDetailSchema = z
  .object({ level: z.enum(TYPE_DICTIONARY_LEVELS), vendorId: UUID.optional(), modelId: UUID.optional(), version: z.number().int().min(1) })
  .strict();
export const eqvMappingPublishedDetailSchema = z
  .object({ equipmentId: EQUIPMENT_ID, mappingHash: REVISION, layoutRevision: REVISION, effectiveFrom: WALL_CLOCK })
  .strict();

// Sample Windows and equipment registration (#1658, ADR-0139 amendment): ids and content hashes only. Never the file, the batch, the Inventory or a label.
const WINDOW_HASH = REVISION;
export const eqvSampleWindowImportedDetailSchema = z
  .object({ equipmentId: EQUIPMENT_ID, windowHash: WINDOW_HASH, state: z.enum(SAMPLE_WINDOW_STATES).extract(['active', 'staged']), counterpartHash: WINDOW_HASH.optional() })
  .strict();
export const eqvSampleWindowReplacedDetailSchema = z.object({ equipmentId: EQUIPMENT_ID, activeHash: WINDOW_HASH, replacedHash: WINDOW_HASH.nullable() }).strict();
export const eqvSampleWindowRetiredDetailSchema = z.object({ equipmentId: EQUIPMENT_ID, windowHash: WINDOW_HASH }).strict();
export const eqvEquipmentRegisteredDetailSchema = z.object({ equipmentId: EQUIPMENT_ID, vendorId: UUID, modelId: UUID }).strict();

export const EQV_AUDIT_EVENT_DETAIL_SCHEMAS = {
  'eqv.layout.draft_created': eqvDraftDetailSchema,
  'eqv.layout.draft_saved': eqvDraftDetailSchema,
  'eqv.layout.revision_published': eqvRevisionPublishedDetailSchema,
  'eqv.template.promoted': eqvTemplatePromotedDetailSchema,
  'eqv.alias_rules.created': eqvAliasRulesDetailSchema,
  'eqv.alias_rules.saved': eqvAliasRulesDetailSchema,
  'eqv.type_dictionary.created': eqvTypeDictionaryDetailSchema,
  'eqv.type_dictionary.saved': eqvTypeDictionaryDetailSchema,
  'eqv.mapping.published': eqvMappingPublishedDetailSchema,
  'eqv.sample_window.imported': eqvSampleWindowImportedDetailSchema,
  'eqv.sample_window.replaced': eqvSampleWindowReplacedDetailSchema,
  'eqv.sample_window.retired': eqvSampleWindowRetiredDetailSchema,
  'eqv.equipment.registered': eqvEquipmentRegisteredDetailSchema,
} as const satisfies Record<(typeof EQV_AUDIT_EVENT_TYPES)[number], z.ZodTypeAny>;
