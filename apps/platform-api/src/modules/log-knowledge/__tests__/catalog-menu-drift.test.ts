import { COMMENT_BODY_MAX } from '@ap/contract-schemas/rich-content';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES, KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY, KNOWLEDGE_ITEM_ACTIVITY_LIMITS,
  KNOWLEDGE_ITEM_FILES_PER_ATTACH,
} from '@ap/feature-shared';

import {
  ASSESSMENT_DIMENSIONS as MENU_ASSESSMENT_DIMENSIONS,
  CATALOG_MANAGE_PERMISSION,
  EVIDENCE_SOURCE_KINDS as MENU_EVIDENCE_SOURCE_KINDS,
  ITEM_LIMITS,
  ITEM_ACTIVITY_CATEGORIES,
  ITEM_ACTIVITY_KINDS_BY_CATEGORY,
  ITEM_ACTIVITY_LIMITS,
  ITEM_COMMENT_BODY_MAX,
  ITEM_FILES_PER_ATTACH,
  ITEM_PUBLISH_PERMISSION,
  SPEC_FIELD_TYPES as MENU_SPEC_FIELD_TYPES,
  SPEC_PUBLISH_PERMISSION,
  SPEC_SAVE_LIMITS,
  LOG_KNOWLEDGE_MENU_ID,
  LOG_KNOWLEDGE_MODELS_MENU_ID,
  MODEL_SORT_IDS as MENU_MODEL_SORT_IDS,
  PROCESS_SORT_IDS as MENU_PROCESS_SORT_IDS,
  SOFTWARE_SORT_IDS as MENU_SOFTWARE_SORT_IDS,
  VENDOR_SORT_IDS as MENU_VENDOR_SORT_IDS,
  catalogActionSpecs,
  ITEM_SORT_IDS as MENU_ITEM_SORT_IDS,
  IMPORT_APPLY_STATUSES as MENU_IMPORT_APPLY_STATUSES,
  IMPORT_RESOLUTIONS as MENU_IMPORT_RESOLUTIONS,
  IMPORT_ROW_SORT_IDS as MENU_IMPORT_ROW_SORT_IDS,
  type importApply,
  type importCancel,
  type importDetailEndpoint,
  type importMap,
  type importPaste,
  type importResolve,
  type importValidate,
  type itemAssess,
  itemActivityEndpoint,
  itemAttachmentPreviewEndpoint,
  type itemAttachFiles,
  type itemComment,
  type itemCreate,
  type itemDeleteFile,
  type itemDerive,
  type itemDetailEndpoint,
  type itemRevise,
  type itemSetArchived,
  type itemsEndpoint,
  type modelSpecEndpoint, type modelSpecRevisionsEndpoint, type specDraftEndpoint, type specChangesEndpoint, type specCoverageEndpoint,
  type specDraftCreate, type specDraftSave, type specPublish, type specReject,
  type specChangeAdd, type specChangeRetire, type specChangeConfirm,
  conceptMappingsEndpoint, conceptSuggestionsEndpoint, conceptPropose, conceptConfirm, conceptReject,
  type specSubjectItemsEndpoint,
  type EvidenceSourceKind,
  importActionSpecs,
  importEndpointSpecs,
  importRowFilterSpecs,
  LOG_KNOWLEDGE_ITEMS_MENU_ID,
  catalogEndpointSpecs,
  itemActionSpecs,
  itemEndpointSpecs,
  searchEndpointSpecs,
  itemFilterSpecs,
  modelEndpointSpecs,
  modelFilterSpecs,
  modelSpecEndpointSpecs,
  specActionSpecs,
  topViewActionSpecs,
  topViewEndpointSpecs,
  processFilterSpecs,
  softwareFilterSpecs,
  vendorFilterSpecs,
  type ImportApplyResult,
  type ImportDetail,
  type ImportPasteResult,
  type ImportResolveInput,
  type ImportRowView,
  type ImportStepResult,
  type ModelRow,
  type ProcessRow,
  type SoftwareRow,
  type VendorRow,
} from '../../../../../../menus/log-dev/log-knowledge/src/endpoints.js';
import { LOG_KNOWLEDGE_MODELS_MENU_ID as SERVER_MODELS_MENU_ID } from '../catalog-menu.js';
import { CATALOG_MENU_PERMISSION } from '../catalog-actions.js';
import { ITEM_MENU_PERMISSION } from '../item-actions.js';
import { SPEC_MENU_PERMISSION } from '../spec-actions.js';
import { REJECT_REASON_MAX, SPEC_BODY_MAX_BYTES, SPEC_FIELD_TYPES, SPEC_ROWS_MAX } from '../domain/spec-input.js';
import { buildLogKnowledgeContribution } from '../catalog-endpoints.js';
import { logKnowledgeContribution } from '../index.js';
import type { DraftDetail, DraftListRow } from '../repositories/draft-read.js';
import type { patchDraft } from '../repositories/draft-write.js';
import type { AccessEffect, AccessMode, AccessTargetKind } from '../domain/access-visibility.js';
import { APPLY_STATUSES, RESOLUTIONS } from '../domain/import-apply.js';
import { IMPORT_ROW_FILTER_SPECS, IMPORT_ROW_SORT_IDS } from '../import-endpoints.js';
import { CATALOG_FILTER_SPECS } from '../domain/catalog-filters.js';
import { ITEM_FILTER_SPECS } from '../domain/item-filters.js';
import {
  ASSESSMENT_DIMENSIONS,
  BODY_MAX,
  CHANGE_NOTE_MAX,
  EVIDENCE_FIELD_MAX,
  EVIDENCE_MAX,
  EVIDENCE_NOTE_MAX,
  RATIONALE_MAX,
  TITLE_MAX,
} from '../domain/item-input.js';
import { EVIDENCE_SOURCE_KINDS } from '../domain/item-vocabulary.js';
import { MODEL_SORT_IDS, PROCESS_SORT_IDS, SOFTWARE_SORT_IDS, VENDOR_SORT_IDS, type Page } from '../repositories/catalog-read.js';
import { ITEM_SORT_IDS } from '../repositories/item-read.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { WireDrift } from '../../menu-dispatch/wire-shape.js';
import { defined } from '../../../test-support/defined.js';

// The server declares the catalog reads and writes (it may not import the menu package at runtime) and the menu
// declares the same ids, keys and filter fields for the client and the mock. This test imports the menu's client-safe
// `src/endpoints.ts` and fails when the two sides differ (#1194 r).
const server = buildLogKnowledgeContribution({ db: {} as never, checkService: {} as never });

type Read = typeof server.endpoints[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Read, { spec: { id: `logKnowledge.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];

type MenuData<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type ActionReply<Name extends string> = Awaited<ReturnType<
  Extract<typeof server.actions[number], { spec: { id: `logKnowledge.${Name}` } }>['handle']
>>;

type UnsafeWire<Value> =
  0 extends 1 & Value ? 'any'
    : [Value] extends [never] ? 'never'
      : Value extends readonly (infer Element)[] ? UnsafeWire<Element>
        : Value extends object ? { [Key in keyof Value]-?: UnsafeWire<Value[Key]> }[keyof Value]
          : never;
type ShapeDrift<Expected, Actual> = WireDrift<Expected, Actual> | WireDrift<Actual, Expected> | UnsafeWire<Actual>;
// TypeScript can infer a union of envelopes where the menu declares one envelope with union data.
type WithData<Envelope, Data> = Data extends unknown ? Envelope & { data: Data } : never;
type SplitData<Reply> = Reply extends { data: infer Data } ? WithData<Omit<Reply, 'data'>, Data> : Reply;
type ReplyDrift<Expected, Actual> = ShapeDrift<SplitData<Expected>, SplitData<Actual>> | UnsafeWire<Actual>;
type QueryReply<Data> = { outcome: 'ok'; data: Data } | { outcome: 'error'; data: null; message: string };
type Receipt<Spec extends { readonly _types?: { data: unknown } }, Version = string> =
  { data: MenuData<Spec>; version: Version };

type ConceptReadReplies = {
  conceptMappings: QueryReply<MenuData<typeof conceptMappingsEndpoint>>;
  conceptSuggestions: QueryReply<MenuData<typeof conceptSuggestionsEndpoint>>;
};
type ConceptActionReplies = {
  conceptPropose: Receipt<typeof conceptPropose, null>;
  conceptConfirm: Receipt<typeof conceptConfirm>;
  conceptReject: Receipt<typeof conceptReject>;
};

it('matches the registered Concept reply and receipt shapes to the menu DTOs', () => {
  type ReadDrift = { [Name in keyof ConceptReadReplies]: ReplyDrift<ConceptReadReplies[Name], Reply<Name>> };
  type ActionDrift = { [Name in keyof ConceptActionReplies]: ReplyDrift<ConceptActionReplies[Name], ActionReply<Name>> };
  expectTypeOf<ReadDrift>().toEqualTypeOf<Record<keyof ConceptReadReplies, never>>();
  expectTypeOf<ActionDrift>().toEqualTypeOf<Record<keyof ConceptActionReplies, never>>();
});

it('marks the same Concept handlers that Menu Dispatch registers', () => {
  const registry = createMenuDispatchRegistry([server]);
  for (const spec of [conceptMappingsEndpoint, conceptSuggestionsEndpoint]) {
    expect(registry.endpoint(spec.id), spec.id).toBe(server.endpoints.find(entry => entry.spec.id === spec.id));
    expect(hasTypedHandler(defined(registry.endpoint(spec.id), spec.id)), spec.id).toBe(true);
  }
  for (const spec of [conceptPropose, conceptConfirm, conceptReject]) {
    expect(registry.action(spec.id), spec.id).toBe(server.actions.find(entry => entry.spec.id === spec.id));
    expect(hasTypedHandler(defined(registry.action(spec.id), spec.id)), spec.id).toBe(true);
  }
});

type SpecReadReplies = {
  modelSpec: QueryReply<MenuData<typeof modelSpecEndpoint>>;
  modelSpecRevisions: QueryReply<MenuData<typeof modelSpecRevisionsEndpoint>>;
  specDraft: QueryReply<MenuData<typeof specDraftEndpoint>>;
  specChanges: QueryReply<MenuData<typeof specChangesEndpoint>>;
  specCoverage: QueryReply<MenuData<typeof specCoverageEndpoint>>;
};
type SpecActionReplies = {
  specDraftCreate: Receipt<typeof specDraftCreate>;
  specDraftSave: Receipt<typeof specDraftSave>;
  specPublish: Receipt<typeof specPublish>;
  specReject: Receipt<typeof specReject>;
  specChangeAdd: Receipt<typeof specChangeAdd, null>;
  specChangeRetire: Receipt<typeof specChangeRetire>;
  specChangeConfirm: Receipt<typeof specChangeConfirm>;
};

it('matches each registered Spec query reply and action receipt to the menu DTO', () => {
  type ReadDrift = { [Name in keyof SpecReadReplies]: ReplyDrift<SpecReadReplies[Name], Reply<Name>> };
  type ActionDrift = { [Name in keyof SpecActionReplies]: ReplyDrift<SpecActionReplies[Name], ActionReply<Name>> };
  expectTypeOf<ReadDrift>().toEqualTypeOf<Record<keyof SpecReadReplies, never>>();
  expectTypeOf<ActionDrift>().toEqualTypeOf<Record<keyof SpecActionReplies, never>>();

  // The plain DTO structurally admits the unchanged DTO. Compare each branch independently as well.
  type Actual = Success<'modelSpec'>;
  type Expected = NonNullable<MenuData<typeof modelSpecEndpoint>>;
  type Effective = { effective: boolean };
  expectTypeOf<ShapeDrift<Exclude<Expected, Effective>, Exclude<NonNullable<Actual>, Effective>>>().toBeNever();
  expectTypeOf<ShapeDrift<Extract<Expected, { effective: false }>, Extract<Actual, { effective: false }>>>().toBeNever();
  expectTypeOf<ShapeDrift<Extract<Expected, { effective: true }>, Extract<Actual, { effective: true }>>>().toBeNever();
});

it('rejects missing and extra fields, nested any and never, and non-array collections in Spec replies', () => {
  type Row = { fields: unknown; id: string };
  type Page = { rows: Row[] };
  expectTypeOf<ShapeDrift<Page, { rows: { fields: unknown }[] }>>().not.toBeNever();
  expectTypeOf<ShapeDrift<Page, { rows: (Row & { extra: boolean })[] }>>().not.toBeNever();
  expectTypeOf<ShapeDrift<Page, { rows: { fields: ReturnType<typeof JSON.parse>; id: string }[] }>>().not.toBeNever();
  expectTypeOf<ShapeDrift<Page, { rows: { fields: never; id: string }[] }>>().not.toBeNever();
  expectTypeOf<ShapeDrift<Page, { rows: never[] }>>().not.toBeNever();
  expectTypeOf<ShapeDrift<Page, { rows: Record<string, Row> }>>().not.toBeNever();
});

it('marks the same Spec handlers that Menu Dispatch registers', () => {
  const registry = createMenuDispatchRegistry([server]);
  for (const [declared, registered] of [
    [server.endpoints, registry.endpoint], [server.actions, registry.action],
  ] as const) {
    for (const entry of declared.filter(({ spec }) => /^logKnowledge\.(modelSpec|spec)(?!SubjectItems)/.test(spec.id))) {
      expect(registered(entry.spec.id), entry.spec.id).toBe(entry);
      expect(hasTypedHandler(entry), entry.spec.id).toBe(true);
    }
  }
});

it('registered item reads preserve the list, current and historical detail wire fields', () => {
  type List = Success<'items'>;
  type Detail = NonNullable<Success<'itemDetail'>>;
  type MenuList = MenuData<typeof itemsEndpoint>;
  type MenuDetail = NonNullable<MenuData<typeof itemDetailEndpoint>>;
  type MenuOwner = MenuList['rows'][number]['owner'];
  // Both producers carry the model identity. Only the software owner carries the SW fields.
  type Owner = Pick<MenuOwner, 'modelId' | 'modelName'> & (
    | { kind: 'model' }
    | ({ kind: 'software' } & Required<Pick<MenuOwner, 'softwareId' | 'versionLabel'>>)
  );
  type WithOwner<Row> = Omit<Row, 'owner'> & { owner: Owner };
  type ExpectedList = Omit<MenuList, 'rows'> & { rows: WithOwner<MenuList['rows'][number]>[] };
  expectTypeOf<List>().not.toBeAny();
  expectTypeOf<List>().not.toBeNever();
  expectTypeOf<WireDrift<ExpectedList, List>>().toBeNever();
  expectTypeOf<WireDrift<List, ExpectedList>>().toBeNever();
  expectTypeOf<Success<'itemDetail'>>().toEqualTypeOf<Detail | null>();
  expectTypeOf<Extract<Reply<'itemDetail'>, { outcome: 'error' }>>()
    .toEqualTypeOf<{ outcome: 'error'; data: null; message: string }>();
  expectTypeOf<Detail>().not.toBeAny();
  expectTypeOf<Detail>().not.toBeNever();
  expectTypeOf<keyof Detail>().toEqualTypeOf<keyof MenuDetail>();
  type AssessmentState = MenuList['rows'][number]['verificationState' | 'processingState'];
  type Collections = {
    assessments: (Omit<MenuDetail['assessments'][number], 'priorState' | 'newState'> & {
      priorState: AssessmentState;
      newState: AssessmentState;
    })[];
    links: WithOwner<MenuDetail['links'][number]>[];
  };
  type Evidence = MenuDetail['revision']['evidence'][number];
  // The menu declares a string here. The server projects the writer's closed set.
  type ExpectedRevision = Omit<MenuDetail['revision'], 'evidence'> & {
    evidence: (Omit<Evidence, 'sourceKind'> & { sourceKind: EvidenceSourceKind })[];
  };
  type ExpectedDetail = Omit<MenuDetail, 'item' | 'revision' | 'archivedAttachmentIds' | keyof Collections> & Collections & {
    item: WithOwner<MenuDetail['item']>;
    revision: ExpectedRevision;
    archivedAttachmentIds: string[];
  };
  expectTypeOf<WireDrift<ExpectedDetail, Detail>>().toBeNever();
  expectTypeOf<WireDrift<Detail, ExpectedDetail>>().toBeNever();
  // The attachment metadata is optional on evidence, and older servers could omit the archive list.
  expectTypeOf<Detail['revision']['evidence'][number]['fileName']>().toEqualTypeOf<string | null | undefined>();
  expectTypeOf<Detail['revision']['evidence'][number]['deleted']>().toEqualTypeOf<boolean | undefined>();
  expectTypeOf<Detail['revision']['evidence'][number]['sourceKind']>().toEqualTypeOf<EvidenceSourceKind>();
  expectTypeOf<Detail['links']>().toEqualTypeOf<Detail['links'][number][]>();
  expectTypeOf<Detail['subjects']>().toEqualTypeOf<Detail['subjects'][number][]>();
  expectTypeOf<Detail['relations']>().toEqualTypeOf<Detail['relations'][number][]>();
  expectTypeOf<Detail['revision']['evidence']>().toEqualTypeOf<Detail['revision']['evidence'][number][]>();
  expectTypeOf<Detail['relations'][number]>().not.toBeAny();
  expectTypeOf<Detail['relations'][number]>().not.toBeNever();
  expectTypeOf<Detail['relations'][number]['targetLabel']>().toEqualTypeOf<string | null>();
  expectTypeOf<Detail['archivedAttachmentIds']>().toEqualTypeOf<string[]>();
});

it('the registered spec subject read preserves the page and the parameter refusal', () => {
  type MenuPage = MenuData<typeof specSubjectItemsEndpoint>;
  type Owner = NonNullable<Success<'itemDetail'>>['item']['owner'];
  type Page = Omit<MenuPage, 'rows'> & {
    rows: (Omit<MenuPage['rows'][number], 'owner'> & { owner: Owner })[];
  };
  type Expected = { outcome: 'ok'; data: Page } | { outcome: 'error'; data: null; message: string };
  expectTypeOf<WireDrift<Expected, Reply<'specSubjectItems'>>>().toBeNever();
  expectTypeOf<WireDrift<Reply<'specSubjectItems'>, Expected>>().toBeNever();
  type Rows = Success<'specSubjectItems'>['rows'];
  expectTypeOf<Rows>().toEqualTypeOf<Rows[number][]>();
  expectTypeOf<Rows[number]['subjectRelation']>().toEqualTypeOf<MenuPage['rows'][number]['subjectRelation']>();
});

it.each(['itemDetail', 'specSubjectItems', 'itemDerive'])('marks the registered %s handler', (name) => {
  const registrations = [...server.endpoints, ...server.actions];
  const registration = registrations.find(entry => entry.spec.id === `logKnowledge.${name}`);
  expect(registration && hasTypedHandler(registration)).toBe(true);
});

it('registered item writes return the menu receipts and a version', () => {
  type Expected = {
    itemCreate: { data: MenuData<typeof itemCreate>; version: string };
    itemRevise: { data: MenuData<typeof itemRevise>; version: string };
    itemAssess: { data: MenuData<typeof itemAssess>; version: string };
    itemDerive: { data: MenuData<typeof itemDerive>; version: string };
    itemSetArchived: { data: MenuData<typeof itemSetArchived>; version: string };
  };
  type Registered = { [Name in keyof Expected]: ActionReply<Name> };
  expectTypeOf<WireDrift<Expected, Registered>>().toBeNever();
  expectTypeOf<WireDrift<Registered, Expected>>().toBeNever();
});

it('matches the registered Item activity, preview and file and comment receipts to the menu DTOs', () => {
  type PreviewReply =
    | { outcome: 'ok'; data: NonNullable<MenuData<typeof itemAttachmentPreviewEndpoint>> }
    | { outcome: 'ok'; data: null; message: 'preview.not_found' }
    | { outcome: 'error'; data: null; message: 'preview.unsupported' }
    | { outcome: 'error'; data: null; message: 'invalid attachment preview params' }
    | { outcome: 'too_large'; data: null; message: 'preview.too_large' }
    | { outcome: 'timeout'; data: null; message: 'preview.timeout' }
    | { outcome: 'forbidden'; data: null };
  expectTypeOf<ReplyDrift<QueryReply<MenuData<typeof itemActivityEndpoint>>, Reply<'itemActivity'>>>().toBeNever();
  expectTypeOf<ReplyDrift<PreviewReply, Reply<'itemAttachmentPreview'>>>().toBeNever();
  expectTypeOf<ReplyDrift<Receipt<typeof itemComment, null>, ActionReply<'itemComment'>>>().toBeNever();
  expectTypeOf<ReplyDrift<Receipt<typeof itemAttachFiles, null>, ActionReply<'itemAttachFiles'>>>().toBeNever();
  expectTypeOf<ReplyDrift<Receipt<typeof itemDeleteFile, null>, ActionReply<'itemDeleteFile'>>>().toBeNever();
});

const itemRegistry = createMenuDispatchRegistry([server]);
it.each([itemActivityEndpoint, itemAttachmentPreviewEndpoint])('marks the registered Item endpoint $id', ({ id }) => {
  expect(hasTypedHandler(defined(itemRegistry.endpoint(id), id)), id).toBe(true);
});
it.each(itemActionSpecs)('marks the registered Item action $id', ({ id }) => {
  expect(hasTypedHandler(defined(itemRegistry.action(id), id)), id).toBe(true);
});

it('the registered import detail returns the full page and required null data on refusal', () => {
  expect(logKnowledgeContribution).toBe(buildLogKnowledgeContribution);
  expectTypeOf<MenuData<typeof importDetailEndpoint>>().toEqualTypeOf<ImportDetail>();
  expectTypeOf<ImportRowView['resolution']>().toEqualTypeOf<'skip' | 'map' | 'create' | 'abort' | null>();
  expectTypeOf<ImportResolveInput['resolutions'][number]['resolution']>().toEqualTypeOf<'skip' | 'map' | 'create'>();
  type DetailReply =
    | { outcome: 'ok'; data: ImportDetail }
    | { outcome: 'error'; data: null; message: string }
    | { outcome: 'forbidden'; data: null; message: string };
  expectTypeOf<WireDrift<DetailReply, Reply<'importDetail'>>>().toBeNever();
  expectTypeOf<WireDrift<Reply<'importDetail'>, DetailReply>>().toBeNever();
  expectTypeOf<Success<'importDetail'>>().branded.toEqualTypeOf<ImportDetail>();
  // The JSON column is intentionally opaque, so require unknown even where a wire check allows any.
  expectTypeOf<Success<'importDetail'>['rows'][number]['normalized']>().toBeUnknown();
});

it('the registered staging actions return the declared step fields and versions', () => {
  type Step = Omit<ImportStepResult, 'counts'>;
  type Validated = Step & Required<Pick<ImportStepResult, 'counts'>>;
  type Resolved = Step & Pick<MenuData<typeof importResolve>, 'resolved'>;
  type StepReplies = {
    importMap: { data: Step; version: string };
    importValidate: { data: Validated; version: string };
    importResolve: { data: Resolved; version: string };
    importCancel: { data: Step; version: string };
  };
  type RegisteredSteps = { [Name in keyof StepReplies]: ActionReply<Name> };
  expectTypeOf<MenuData<typeof importMap>>().toEqualTypeOf<ImportStepResult>();
  expectTypeOf<MenuData<typeof importValidate>>().toEqualTypeOf<ImportStepResult>();
  expectTypeOf<MenuData<typeof importCancel>>().toEqualTypeOf<ImportStepResult>();
  expectTypeOf<MenuData<typeof importResolve>>().branded.toEqualTypeOf<ImportStepResult & { resolved: number }>();
  expectTypeOf<WireDrift<StepReplies, RegisteredSteps>>().toBeNever();
  expectTypeOf<WireDrift<RegisteredSteps, StepReplies>>().toBeNever();
});

it('the registered paste action returns the complete menu receipt with a null version', () => {
  type Paste = ActionReply<'importPaste'>;
  type Expected = { data: MenuData<typeof importPaste>; version: null };
  expectTypeOf<MenuData<typeof importPaste>>().toEqualTypeOf<ImportPasteResult>();
  expectTypeOf<WireDrift<Expected, Paste>>().toBeNever();
  expectTypeOf<WireDrift<Paste, Expected>>().toBeNever();
});

it('the registered apply action returns progress and every refusal with a null version', () => {
  type Apply = ActionReply<'importApply'>;
  expectTypeOf<MenuData<typeof importApply>>().branded.toEqualTypeOf<ImportApplyResult>();
  expectTypeOf<WireDrift<{ data: ImportApplyResult; version: null }, Apply>>().toBeNever();
  expectTypeOf<WireDrift<Apply['data'], ImportApplyResult>>().toBeNever();
  expectTypeOf<Apply['version']>().toEqualTypeOf<null>();
});

it('registered catalog reads produce the menu pages', () => {
  expectTypeOf<Success<'vendors'>>().not.toBeAny();
  expectTypeOf<Success<'vendors'>>().branded.toEqualTypeOf<{ rows: VendorRow[]; total: number }>();
  expectTypeOf<Success<'processes'>>().not.toBeAny();
  expectTypeOf<Success<'processes'>>().branded.toEqualTypeOf<{ rows: ProcessRow[]; total: number }>();
  expectTypeOf<Success<'models'>>().not.toBeNever();
  expectTypeOf<Success<'models'>>().not.toBeAny();
  // The shared model reader supplies modelItemCount only for Explore.
  expectTypeOf<Success<'models'>>().branded.toEqualTypeOf<{
    rows: (ModelRow & { modelItemCount?: number })[];
    total: number;
  }>();
  expectTypeOf<Success<'models'>['rows'][number]['processes']>().toEqualTypeOf<ModelRow['processes']>();
  expectTypeOf<Success<'softwareVersions'>>().not.toBeAny();
  expectTypeOf<Success<'softwareVersions'>>().branded.toEqualTypeOf<{ rows: SoftwareRow[]; total: number }>();
});

it('the registered access read produces the documented rule page and nullable replies', () => {
  // This server-only endpoint has no menu DTO.
  type AccessRuleRow = {
    ruleId: string;
    granteeKind: 'actor';
    granteeId: string;
    effect: AccessEffect;
    validUntil: string | null;
    state: 'active' | 'expired' | 'revoked';
    createdBy: string;
    createdAt: string;
    revokedAt: string | null;
    revokedBy: string | null;
  };
  type Data = NonNullable<Success<'accessRules'>>;
  expectTypeOf<Data>().not.toBeNever();
  expectTypeOf<Data>().not.toBeAny();
  expectTypeOf<Data>().branded.toEqualTypeOf<{
    target: { kind: AccessTargetKind; id: string; accessMode: AccessMode; version: string };
    rows: AccessRuleRow[];
    total: number;
  }>();
  expectTypeOf<null>().toExtend<Success<'accessRules'>>();
  expectTypeOf<Extract<Reply<'accessRules'>, { outcome: 'error' }>['data']>().toEqualTypeOf<null>();
});

// The item reads (ADR-0109) sit on their own menu ids; the model reads (menu `log-knowledge-models`, #1197 s1) are
// compared below, then the item reads (menu `log-knowledge-items`, #1197 s2).
// The import staging declarations (#1195 a) share the catalog menu id and are compared in their own block below.
const isImport = (id: string) => id.startsWith('logKnowledge.import');
// The knowledge draft declarations (#1198 a) are server-only for now: the client menu declares no draft endpoints yet.
const isDraft = (id: string) => id.startsWith('logKnowledge.draft');
const serverEndpoints = (server.endpoints ?? []).filter((e) => e.spec.menuId === LOG_KNOWLEDGE_MENU_ID && !isImport(e.spec.id));
const serverActions = (server.actions ?? []).filter((a) => a.spec.menuId === LOG_KNOWLEDGE_MENU_ID && !isImport(a.spec.id));
const serverImportEndpoints = (server.endpoints ?? []).filter((e) => isImport(e.spec.id));
const serverImportActions = (server.actions ?? []).filter((a) => isImport(a.spec.id));
// The Top View pointer reads and writes (#1656) have their own block below.
const isTopView = (id: string) => /^logKnowledge\.(modelTopView|topViewRevisionOptions|linkTopView|unlinkTopView)$/.test(id);
const sorted = (keys: Iterable<string>) => [...keys].sort();

it('registers the draft reads on the server with offset pagination and no client draft reads', () => {
  expect(logKnowledgeContribution).toBe(buildLogKnowledgeContribution);
  expect(itemEndpointSpecs.map(spec => spec.id).filter(isDraft)).toEqual([]);
  expect(server.endpoints.filter(endpoint => isDraft(endpoint.spec.id)).map(endpoint => endpoint.spec)).toEqual([
    {
      id: 'logKnowledge.drafts', menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID, permission: 'platform:view',
      paramKeys: ['q', 'page', 'pageSize', 'sorting', 'filters'], requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    {
      id: 'logKnowledge.draftDetail', menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID, permission: 'platform:view',
      paramKeys: ['draftId'], requiresScope: false, context: {}, mergeTimeDomain: false,
    },
  ]);
});

it('the registered draft producers return the private read shapes and required null on refusal', () => {
  type Refusal = { outcome: 'error'; data: null; message: string };
  type List = { outcome: 'ok'; data: Page<DraftListRow> } | Refusal;
  type Detail = { outcome: 'ok'; data: DraftDetail | null } | Refusal;
  expectTypeOf<WireDrift<List, Reply<'drafts'>>>().toBeNever();
  expectTypeOf<WireDrift<Detail, Reply<'draftDetail'>>>().toBeNever();
  expectTypeOf<Success<'drafts'>>().branded.toEqualTypeOf<Page<DraftListRow>>();
  expectTypeOf<Success<'draftDetail'>>().branded.toEqualTypeOf<DraftDetail | null>();
  expectTypeOf<NonNullable<Success<'draftDetail'>>['proposal']>().toBeUnknown();
});

it('the actual draft patch writer exposes the stored status vocabulary', () => {
  type Status = NonNullable<Parameters<typeof patchDraft>[4]['status']>;
  expectTypeOf<Status>().toEqualTypeOf<'draft' | 'submitted' | 'changes_requested' | 'approved' | 'rejected' | 'withdrawn'>();
});

describe('log knowledge menu declarations vs the server', () => {
  it('uses one menu id and one menu permission name for the writes', () => {
    expect(LOG_KNOWLEDGE_MENU_ID).toBe('log-knowledge-catalog');
    expect(CATALOG_MANAGE_PERMISSION).toBe(CATALOG_MENU_PERMISSION);
  });

  it('declares the same five reads in the same order', () => {
    expect(catalogEndpointSpecs.map((s) => s.id)).toEqual(serverEndpoints.map((e) => e.spec.id));
    catalogEndpointSpecs.forEach((menu, i) => {
      const spec = serverEndpoints[i]?.spec;
      expect(sorted(Object.keys(menu.paramKeys)), menu.id).toEqual(sorted(spec?.paramKeys ?? []));
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, context: menu.context, mergeTimeDomain: menu.mergeTimeDomain },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, context: spec?.context, mergeTimeDomain: spec?.mergeTimeDomain });
    });
  });

  it('declares the same twelve writes in the same order', () => {
    expect(serverActions).toHaveLength(12);
    expect(catalogActionSpecs.map((s) => s.id)).toEqual(serverActions.map((a) => a.spec.id));
    catalogActionSpecs.forEach((menu, i) => {
      const spec = serverActions[i]?.spec;
      expect(sorted(Object.keys(menu.inputKeys)), menu.id).toEqual(sorted(spec?.inputKeys ?? []));
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual([...(spec?.invalidates ?? [])]);
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, concurrency: menu.concurrency },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, concurrency: spec?.concurrency });
    });
  });

  it.each([
    ['vendors', vendorFilterSpecs, VENDOR_SORT_IDS, MENU_VENDOR_SORT_IDS],
    ['processes', processFilterSpecs, PROCESS_SORT_IDS, MENU_PROCESS_SORT_IDS],
    ['models', modelFilterSpecs, MODEL_SORT_IDS, MENU_MODEL_SORT_IDS],
    ['softwareVersions', softwareFilterSpecs, SOFTWARE_SORT_IDS, MENU_SOFTWARE_SORT_IDS],
  ] as const)('%s: same filter fields, operators, multiple and cell, and the same sort ids', (name, menuSpecs, serverSort, menuSort) => {
    const serverSpecs: Record<string, { ops: readonly string[]; multiple: boolean; cell: string }> = CATALOG_FILTER_SPECS[name];
    expect(sorted(Object.keys(menuSpecs))).toEqual(sorted(Object.keys(serverSpecs)));
    for (const [field, spec] of Object.entries(menuSpecs)) {
      expect(spec.kind, `${name}.${field}`).toBe('enum');
      if (spec.kind !== 'enum') continue;
      const mirror = serverSpecs[field];
      expect(
        { ops: sorted(spec.ops ?? []), multiple: spec.multiple !== false, cell: spec.cell ?? 'scalar' },
        `${name}.${field}`,
      ).toEqual({ ops: sorted(mirror?.ops ?? []), multiple: mirror?.multiple, cell: mirror?.cell });
    }
    expect([...menuSort]).toEqual([...serverSort]);
  });
});

describe('model reads (menu log-knowledge-models) vs the server', () => {
  const serverModelEndpoints = (server.endpoints ?? []).filter((e) => e.spec.menuId === LOG_KNOWLEDGE_MODELS_MENU_ID && !isTopView(e.spec.id));

  it('uses the server menu id', () => {
    expect(LOG_KNOWLEDGE_MODELS_MENU_ID).toBe(SERVER_MODELS_MENU_ID);
  });

  // The two model reads of #1197 s1 followed by the model spec reads of #1196 a, b1, c, the #1496 coverage badge read, e (mappings, suggestions) and f (subject items).
  const menuModelReads = [...modelEndpointSpecs, ...modelSpecEndpointSpecs];

  it('declares the same ten reads in the same order, with the same keys, right and workspace rule', () => {
    expect(serverModelEndpoints).toHaveLength(10);
    expect(menuModelReads.map((s) => s.id)).toEqual(serverModelEndpoints.map((e) => e.spec.id));
    menuModelReads.forEach((menu, i) => {
      const spec = serverModelEndpoints[i]?.spec;
      expect(sorted(Object.keys(menu.paramKeys)), menu.id).toEqual(sorted(spec?.paramKeys ?? []));
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, context: menu.context, mergeTimeDomain: menu.mergeTimeDomain },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, context: spec?.context, mergeTimeDomain: spec?.mergeTimeDomain });
    });
  });

  it('exploreModels takes the filters and sort ids of the models read', () => {
    // The server parses exploreModels with `CATALOG_FILTER_SPECS.models` and `MODEL_SORT_IDS` (item-endpoints.ts); the menu reuses its models declarations.
    expect(sorted(Object.keys(modelFilterSpecs))).toEqual(sorted(Object.keys(CATALOG_FILTER_SPECS.models)));
    expect([...MENU_MODEL_SORT_IDS]).toEqual([...MODEL_SORT_IDS]);
  });
});

// The four item reads of the `log-knowledge-items` menu (#1197 s2); the model reads are node s1's block.
describe('log knowledge item reads vs the server', () => {
  const serverItemReads = (server.endpoints ?? []).filter((e) => e.spec.menuId === LOG_KNOWLEDGE_ITEMS_MENU_ID && !isDraft(e.spec.id));

  it('declares the same four reads on the same menu in the same order', () => {
    expect(serverItemReads).toHaveLength(4);
    expect(itemEndpointSpecs.map((s) => s.id)).toEqual(serverItemReads.map((e) => e.spec.id));
    itemEndpointSpecs.forEach((menu, i) => {
      const spec = serverItemReads[i]?.spec;
      expect(sorted(Object.keys(menu.paramKeys)), menu.id).toEqual(sorted(spec?.paramKeys ?? []));
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, context: menu.context, mergeTimeDomain: menu.mergeTimeDomain },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, context: spec?.context, mergeTimeDomain: spec?.mergeTimeDomain });
    });
  });

  it('shares the activity categories and limits the mock validates', () => {
    expect(ITEM_ACTIVITY_CATEGORIES).toEqual(KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES);
    expect(ITEM_ACTIVITY_KINDS_BY_CATEGORY).toEqual(KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY);
    expect(ITEM_ACTIVITY_LIMITS).toEqual(KNOWLEDGE_ITEM_ACTIVITY_LIMITS);
    expect(ITEM_FILES_PER_ATTACH).toBe(KNOWLEDGE_ITEM_FILES_PER_ATTACH);
    expect(ITEM_COMMENT_BODY_MAX).toEqual(COMMENT_BODY_MAX);
  });

  it('items: same filter fields, operators, multiple, cell and enum values, and the same sort ids', () => {
    const serverSpecs: Record<string, { ops: readonly string[]; multiple: boolean; cell: string; values: 'boolean' | 'uuid' | 'enum' | 'text'; allowed?: readonly string[] }> = ITEM_FILTER_SPECS;
    expect(sorted(Object.keys(itemFilterSpecs))).toEqual(sorted(Object.keys(serverSpecs)));
    for (const [field, spec] of Object.entries(itemFilterSpecs)) {
      expect(spec.kind, `items.${field}`).toBe('enum');
      if (spec.kind !== 'enum') continue;
      const mirror = serverSpecs[field];
      expect(
        { ops: sorted(spec.ops ?? []), multiple: spec.multiple !== false, cell: spec.cell ?? 'scalar' },
        `items.${field}`,
      ).toEqual({ ops: sorted(mirror?.ops ?? []), multiple: mirror?.multiple, cell: mirror?.cell });
      // A field with a closed vocabulary lists exactly the server's values; the uuid and boolean fields carry their own shape rules.
      if (mirror?.allowed) expect(sorted(spec.options.map((o) => o.value)), `items.${field} values`).toEqual(sorted(mirror.allowed));
      // Value shapes: a boolean field offers exactly 'true'/'false'; a uuid field has no closed vocabulary (the menu lists none, the server takes uuid strings).
      if (mirror?.values === 'boolean') expect(sorted(spec.options.map((o) => o.value)), `items.${field} boolean values`).toEqual(['false', 'true']);
      if (mirror?.values === 'uuid') expect(spec.options, `items.${field} uuid values`).toEqual([]);
      if (mirror?.values === 'enum') expect(mirror.allowed, `items.${field} enum has a vocabulary`).toBeDefined();
    }
    expect([...MENU_ITEM_SORT_IDS]).toEqual([...ITEM_SORT_IDS]);
  });
});

// The four model spec writes of the `log-knowledge-models` menu (#1196 b1): same comparison as the item writes.
describe('log knowledge model spec writes vs the server', () => {
  const serverSpecActions = (server.actions ?? []).filter((a) => a.spec.menuId === LOG_KNOWLEDGE_MODELS_MENU_ID && !isTopView(a.spec.id));

  it("uses the server's menu permission name for the writes and the draft read", () => {
    expect(SPEC_PUBLISH_PERMISSION).toBe(SPEC_MENU_PERMISSION);
  });

  it('declares the same ten writes on the same menu in the same order', () => {
    expect(serverSpecActions).toHaveLength(10);
    expect(specActionSpecs.map((s) => s.id)).toEqual(serverSpecActions.map((a) => a.spec.id));
    specActionSpecs.forEach((menu, i) => {
      const spec = serverSpecActions[i]?.spec;
      expect(sorted(Object.keys(menu.inputKeys)), menu.id).toEqual(sorted(spec?.inputKeys ?? []));
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual([...(spec?.invalidates ?? [])]);
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, concurrency: menu.concurrency },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, concurrency: spec?.concurrency });
    });
  });

  it('invalidates reads that are endpoints of the same menu', () => {
    const modelReadIds = (server.endpoints ?? []).filter((e) => e.spec.menuId === LOG_KNOWLEDGE_MODELS_MENU_ID && !isTopView(e.spec.id)).map((e) => e.spec.id);
    for (const menu of specActionSpecs) for (const read of menu.invalidates) expect(modelReadIds, menu.id).toContain(read.id);
  });

  it('shares the field vocabulary and the call caps', () => {
    expect([...MENU_SPEC_FIELD_TYPES]).toEqual([...SPEC_FIELD_TYPES]);
    expect(SPEC_SAVE_LIMITS).toEqual({ rows: SPEC_ROWS_MAX, bodyBytes: SPEC_BODY_MAX_BYTES, rejectReason: REJECT_REASON_MAX });
  });
});

// The item writes of the `log-knowledge-items` menu: ids, menu, input keys, concurrency, permission,
// scope and the reads they invalidate.
describe('log knowledge item writes vs the server', () => {
  const serverItemActions = (server.actions ?? []).filter((a) => a.spec.menuId === LOG_KNOWLEDGE_ITEMS_MENU_ID && !isDraft(a.spec.id));

  it('uses the server\'s menu permission name for the writes', () => {
    expect(ITEM_PUBLISH_PERMISSION).toBe(ITEM_MENU_PERMISSION);
  });

  it('declares the same eight writes on the same menu in the same order', () => {
    expect(serverItemActions).toHaveLength(8);
    expect(itemActionSpecs.map((s) => s.id)).toEqual(serverItemActions.map((a) => a.spec.id));
    itemActionSpecs.forEach((menu, i) => {
      const spec = serverItemActions[i]?.spec;
      expect(sorted(Object.keys(menu.inputKeys)), menu.id).toEqual(sorted(spec?.inputKeys ?? []));
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual([...(spec?.invalidates ?? [])]);
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, concurrency: menu.concurrency },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, concurrency: spec?.concurrency });
    });
  });

  it('invalidates reads that are endpoints of the same menu', () => {
    const itemReadIds = itemEndpointSpecs.map((s) => s.id).filter(id => id !== 'logKnowledge.itemAttachmentPreview');
    const activityId = 'logKnowledge.itemActivity';
    const narrowerInvalidations: Record<string, readonly string[]> = {
      'logKnowledge.itemComment': [activityId],
      'logKnowledge.itemAttachFiles': [activityId, 'logKnowledge.itemDetail'],
      'logKnowledge.itemDeleteFile': [activityId, 'logKnowledge.itemDetail'],
      'logKnowledge.itemSetArchived': itemReadIds.filter((id) => id !== activityId),
    };
    for (const menu of itemActionSpecs) {
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual(narrowerInvalidations[menu.id] ?? itemReadIds);
    }
  });

  it('shares the input vocabularies and limits the mock validates against', () => {
    expect([...MENU_EVIDENCE_SOURCE_KINDS]).toEqual([...EVIDENCE_SOURCE_KINDS]);
    expect([...MENU_ASSESSMENT_DIMENSIONS]).toEqual([...ASSESSMENT_DIMENSIONS]);
    expect(ITEM_LIMITS).toEqual({
      title: TITLE_MAX, body: BODY_MAX, evidence: EVIDENCE_MAX, evidenceField: EVIDENCE_FIELD_MAX,
      evidenceNote: EVIDENCE_NOTE_MAX, changeNote: CHANGE_NOTE_MAX, rationale: RATIONALE_MAX,
    });
  });
});

describe('log knowledge search menu vs the server', () => {
  it('declares the same search and suggestion requests without Context coupling', () => {
    for (const menu of searchEndpointSpecs) {
      const spec = server.endpoints?.find(endpoint => endpoint.spec.id === menu.id)?.spec;
      expect(spec, menu.id).toBeDefined();
      expect(Object.keys(menu.paramKeys).sort(), menu.id).toEqual([...(spec?.paramKeys ?? [])].sort());
      expect({ menuId: menu.menuId, permission: menu.permission, context: menu.context, requiresScope: menu.requiresScope, mergeTimeDomain: menu.mergeTimeDomain }, menu.id)
        .toEqual({ menuId: spec?.menuId, permission: spec?.permission, context: spec?.context, requiresScope: spec?.requiresScope, mergeTimeDomain: spec?.mergeTimeDomain });
    }
  });
});

describe('catalog import staging declarations (#1195 a) vs the server', () => {
  it('declares the same read in the same order, with the same keys, right and workspace rule', () => {
    expect(serverImportEndpoints).toHaveLength(1);
    expect(importEndpointSpecs.map((s) => s.id)).toEqual(serverImportEndpoints.map((e) => e.spec.id));
    importEndpointSpecs.forEach((menu, i) => {
      const spec = serverImportEndpoints[i]?.spec;
      expect(sorted(Object.keys(menu.paramKeys)), menu.id).toEqual(sorted(spec?.paramKeys ?? []));
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, context: menu.context, mergeTimeDomain: menu.mergeTimeDomain },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, context: spec?.context, mergeTimeDomain: spec?.mergeTimeDomain });
    });
  });

  it('declares the same six actions in the same order, with keys, permission, concurrency and invalidations', () => {
    expect(serverImportActions).toHaveLength(6);
    expect(importActionSpecs.map((s) => s.id)).toEqual(serverImportActions.map((a) => a.spec.id));
    importActionSpecs.forEach((menu, i) => {
      const spec = serverImportActions[i]?.spec;
      expect(sorted(Object.keys(menu.inputKeys)), menu.id).toEqual(sorted(spec?.inputKeys ?? []));
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual([...(spec?.invalidates ?? [])]);
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, concurrency: menu.concurrency },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, concurrency: spec?.concurrency });
    });
  });

  it('importDetail: same filter field, operators, allowed values and sort ids', () => {
    expect(sorted(Object.keys(importRowFilterSpecs))).toEqual(sorted(Object.keys(IMPORT_ROW_FILTER_SPECS)));
    const menu = importRowFilterSpecs.planState;
    expect(menu?.kind).toBe('enum');
    if (menu?.kind !== 'enum') return;
    expect(sorted(menu.ops ?? [])).toEqual(sorted(IMPORT_ROW_FILTER_SPECS.planState.ops));
    expect(sorted(menu.options.map((o) => o.value))).toEqual(sorted(IMPORT_ROW_FILTER_SPECS.planState.allowed));
    expect([...MENU_IMPORT_ROW_SORT_IDS]).toEqual([...IMPORT_ROW_SORT_IDS]);
  });

  it('importDetail: the applyStatus filter and the resolution vocabulary match', () => {
    const menu = importRowFilterSpecs.applyStatus;
    expect(menu?.kind).toBe('enum');
    if (menu?.kind !== 'enum') return;
    expect(sorted(menu.ops ?? [])).toEqual(sorted(IMPORT_ROW_FILTER_SPECS.applyStatus.ops));
    expect(sorted(menu.options.map((o) => o.value))).toEqual(sorted(IMPORT_ROW_FILTER_SPECS.applyStatus.allowed));
    expect(sorted(MENU_IMPORT_APPLY_STATUSES)).toEqual(sorted(APPLY_STATUSES));
    expect(sorted(MENU_IMPORT_RESOLUTIONS)).toEqual(sorted(RESOLUTIONS));
  });
});

// The Top View pointer: two reads and two writes of the models menu (#1656), compared in the server's order.
describe('model Top View pointer declarations vs the server', () => {
  const serverReads = (server.endpoints ?? []).filter((e) => isTopView(e.spec.id));
  const serverWrites = (server.actions ?? []).filter((a) => isTopView(a.spec.id));

  it('declares the same two reads with the same keys, right and workspace rule', () => {
    expect(topViewEndpointSpecs.map((s) => s.id)).toEqual(serverReads.map((e) => e.spec.id));
    topViewEndpointSpecs.forEach((menu, i) => {
      const spec = serverReads[i]?.spec;
      expect(sorted(Object.keys(menu.paramKeys)), menu.id).toEqual(sorted(spec?.paramKeys ?? []));
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, context: menu.context, mergeTimeDomain: menu.mergeTimeDomain },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, context: spec?.context, mergeTimeDomain: spec?.mergeTimeDomain });
    });
  });

  it('declares the same two writes, versioned, on the catalog-manage right, invalidating modelTopView', () => {
    expect(topViewActionSpecs.map((s) => s.id)).toEqual(serverWrites.map((a) => a.spec.id));
    topViewActionSpecs.forEach((menu, i) => {
      const spec = serverWrites[i]?.spec;
      expect(sorted(Object.keys(menu.inputKeys)), menu.id).toEqual(sorted(spec?.inputKeys ?? []));
      expect(menu.invalidates.map((e) => e.id), menu.id).toEqual([...(spec?.invalidates ?? [])]);
      expect(
        { menuId: menu.menuId, permission: menu.permission, requiresScope: menu.requiresScope, concurrency: menu.concurrency },
        menu.id,
      ).toEqual({ menuId: spec?.menuId, permission: spec?.permission, requiresScope: spec?.requiresScope, concurrency: spec?.concurrency });
      expect(spec?.permission).toBe(CATALOG_MENU_PERMISSION);
    });
  });
});
