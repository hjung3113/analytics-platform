# Domain Module Boundaries

## Module Ownership

These modules are bounded product-system implementations inside
`apps/platform-api/src/modules/*`. They are not separate deployable services in the
MVP architecture.

## Logical Domains → Backend Module Directories

The following directories are the server-registered module surfaces (with
`core` also providing shared services used during server assembly):

| Logical domain | Actual module directory |
| --- | --- |
| Analytics Area | `apps/platform-api/src/modules/analytics-areas` |
| Attachments | `apps/platform-api/src/modules/attachments` |
| Authentication | `apps/platform-api/src/modules/auth` |
| Core services | `apps/platform-api/src/modules/core` |
| Dashboard | `apps/platform-api/src/modules/dashboard` |
| Entity Linking | `apps/platform-api/src/modules/entity-links` |
| Finding | `apps/platform-api/src/modules/findings` |
| Managed System Registry | `apps/platform-api/src/modules/managed-systems` |
| Milestones | `apps/platform-api/src/modules/milestones` |
| Navigation | `apps/platform-api/src/modules/nav` |
| Notifications | `apps/platform-api/src/modules/notifications` |
| Permission | `apps/platform-api/src/modules/permissions` |
| Platform Entity Read | `apps/platform-api/src/modules/platform-entity-read` — dependency-leaf contract (`PlatformEntityReadProvider`, `createEntityReadProviderRegistry`, `projectPlatformEntity`, `nullOnEntityReadRefusal`) importing no other server module; `platform-port` and entity-owning adapters (`voc`, `findings`, `tasks`) depend inward on it so no cyclic module edges (eager or type-inclusive) are added. Each registration declares its allowlisted `extraFields` and the core copies only base fields plus those |
| Platform Port | `apps/platform-api/src/modules/platform-port` — reads other modules only through their services and barrels: `auth` (session, actor list), `permissions` check service, `createPermissionAdminTargetLabelReader` (no source-summary dependency), and site-grant read (`readActiveSiteScopeGrants`, `grantedRoomsBySite`, for the access directory's `sites`), and `core/audit` (allowlisted projection); entity reads (`getEntity`, `entityAudit`, labeled `auditTrail`) go through the `PlatformEntityReadProvider` registry (`platform-entity-read/index.ts`, built at server assembly from the contributed `voc`, `findings`, and `tasks` provider adapters, `composition/reference.ts`), never directly naming product services, never a repo, and never the entity-link provider `canRead`; writes only its own `platform.*` tables (`usage_events`, `client_errors`; platform ADR-0069 decision 1) and `core.sessions.csrf_token`. Its shared transport (`transport.ts`: no-store, malformed-JSON judgment, error handler, cookie-session lookup) and Seoul wall-clock formatter (`seoul-clock.ts`) are reused by the notice and menu-query modules |
| Platform Notices | `apps/platform-api/src/modules/platform-notices` — notice persistence and management routes (`platform.notices`, its delete tombstones `platform.notice_deletions`, #1106, ADR-0098 §4). Registered as a child of the platform-port plugin so it inherits that transport; imports only platform-port's `envelope`, `permissions`, `transport`, `seoul-clock` and `text-safety` files, the permission check service, Core's idempotency service (never its table) and Core's audit service (injected as `audit`); owns the notice write order, its own transaction and the `home.notices` projection query. Every successful create / update / delete / restore records `platform_notice_created` / `_updated` / `_deleted` / `_restored` (ids and revisions only, never notice prose) through `core/audit` in the same transaction, before the idempotency receipt; an audit failure rolls the mutation back and a replay writes no second row |
| Menu Query | `apps/platform-api/src/modules/menu-query` — `POST /api/v1/menu-query` (ADR-0095 §1): the route plugin and the `home.notices` declaration (`home-notices.ts`), which reads through the platform-notices service. Judgment is the Menu Dispatch engine's; this module only says which declarations the route serves when no shared registry is passed |
| Menu Dispatch | `apps/platform-api/src/modules/menu-dispatch` (#1193) — the generic, declaration-driven engine behind `POST /api/v1/menu-query` and `POST /api/v1/menu-action`. Business modules contribute endpoint/action declarations (`MenuDispatchContribution`, passed to `buildServer({ menuDispatch })`); the registry validates them at startup (duplicate ids, `invalidates` are same-menu endpoints, a `version` action has `currentVersion`, `limits` rules; `requiresScope` is refused without an injected Scope resolver, #1087; `mergeTimeDomain` also needs the deployment's valid Site time-domain guarantees (`timeDomainAssertions`, ADR-0172), `requiresScope` and an applied time — step 7, real-server-checklist §3) and a failure stops the boot. An action's `authorize(actor, tx, input?)` gets the raw request input at every call (before replay, after the idempotency lock, after the version read), so an input-dependent right is judged on a replay too. It owns only the judgment order (real-server-checklist §3), the (actor, key) advisory lock and the replay record in `core.idempotency_keys` through Core's idempotency service; it reads and writes no business table and writes no audit row — a declaration's handler writes its own rows and audit in the engine's transaction. Imports platform-port's `transport`, `csrf`, `permissions` and `text-safety` files and Core's idempotency service; installs the platform transport itself like Menu Query |
| Core and products (server assembly) | `apps/platform-api/src/composition` (#4466) — not a module. `core-server.ts` (`buildCoreServer`), `core-jobs.ts` and `entrypoints/run-core-server.ts` import no Log, EQV or Reference module; `entrypoints/core.ts` boots them alone. `log.ts`, `equipment-visualization.ts` and `reference.ts` (dashboard, findings, milestones, nav, saved-views, surveys, task-requests, tasks, voc, voc-clusters) hold those products' contributions, and only `server.ts`, `menu-contributions.ts` and `entrypoints/run-server.ts` (the shipped server) import them. `contributions.ts` declares one named input per seam: route plugins with a mount point (one plugin may also return routes for later points), menus, entity-link ends, attachment parent readers, notification subjects, entity read providers, permission source summaries, the received-log upload permission, and job registrars with a position before or after the core jobs (given to the runner, not the server). Five single-valued ports belong to Reference (`PRODUCT_PORTS`: recovery recorder, finding reconciler, VOC follow-up reader, task assignee reader, VOC attachment readers): an assembly gives all or none, a part of them stops the boot, and the shipped assembly fails type-check when any named server input is missing. Neither the types nor the boot catch what an array input leaves out (a route plugin, a menu, a link end) or a missing job registrar: that product part is then absent, as described below. A repeated key, or one the core owns, stops the boot before a database, worker or listener opens. Attachment kinds are checked on the contributed descriptors at that point, and again on the built readers while the server is built. The one exception is the menu registry: every check it makes (repeated endpoint, action, unimplemented-endpoint, replay-judge and permission keys, a permission that shadows a kernel one, and each declaration's own rules) runs while the server is built, after the job-registration step (with `JOBS_DISABLED` no worker starts) and before it listens, and a failure still stops the boot. An absent product has no route, job, pool or menu operation: a request gets the unknown-route or unknown-operation answer. Its entity types are unknown, its link ends and notification subjects resolve to nothing, a file linked to a VOC is denied, and `GET /actors` refuses `taskAssigneeManagedSystemId` |
| Menu Declarations (server assembly) | `apps/platform-api/src/menu-declarations.ts` (#1729, ADR-0146/0147/0148) — not a module: the production entry's one-file assembly of the deployment declaration path. `loadMenuDeclarationSetup` reads the `MENU_DECLARATIONS_FILE` bundle, checks it against the `MENU_DECLARATIONS_SNAPSHOT_FILE` menu declaration snapshot (required with the bundle; `menu-dispatch/menu-snapshot.ts`, ADR-0156), the Ed25519 identity key and (when configured) the grant-service Scope resolver, and returns the declared contribution, the optional Scope resolver, and the bundle's validated Site-wide guarantees when present. The production entry passes these guarantees to `buildServer` as `timeDomainAssertions` (ADR-0172, [real-server checklist §3](../../../docs/integration/real-server-checklist.md#3-menuquery-판정-순서)). Fail closed on any missing/invalid input before HTTP starts; no key or token material in thrown messages; `MENU_DECLARATIONS_FILE` unset → nothing is built. Imports the menu-dispatch leaf modules (`declarations-file`, `declared-endpoints`, `forwarder`, `identity-token`, `http-scope-resolver`) and the permissions check service; never the synthetic resolver |
| Equipment Visualization (eqv) | `apps/platform-api/src/modules/eqv` (#1645, ADR-0135) — owns the `eqv` schema (`layout_draft`, immutable `layout_revision`, create-only `template`, `equipment` (SELECT and a four-column INSERT for `registerEquipment`, #1658; no UPDATE or DELETE); migration 0121; #1658 adds `alias_rules`, `type_dictionary`, immutable `mapping_version` and `baseline_inventory`, `binding`; migration 0124, ADR-0139; the Sample Window·Fleet PR adds `sample_window` and `baseline_inventory.window_id`, migration 0125, ADR-0139 amendment), the Layout/Template reads and the `saveDraft` / `publishRevision` / `promoteTemplate` actions and the Onboarding reads (including Fleet and the Sample Window reads) and `saveAliasRules` / `saveTypeDictionary` / `publishMapping` / `importSampleWindow` / `replaceSampleWindow` / `retireSampleWindow` / `registerEquipment` actions (menu `eqv-onboarding`) contributed to Menu Dispatch, and the capabilities `eqv.view` / `eqv.layout.edit` / `eqv.layout.publish` / `eqv.rules.edit` / `eqv.dictionary.global_edit` / `eqv.mapping.publish` / `eqv.window.import`. It reads the Hub model of an equipment only through `knowledgeLookup.getModel` (`KnowledgeModelRef.vendorId`) and a vendor's existence only through `knowledgeLookup.getVendor`. The only package outside `@ap/*` it imports is `@eqv/core` (pure domain validation; ESLint server preset allows exactly that); `equipment.model_id` is a Hub catalog id with no FK (the Onboarding writes check it through `knowledgeLookup`). Real-server Site Scope is enforced by capability only until #1087; behavior is owned by docs/architecture/platform-api/api/eqv.md |
| Log Knowledge | `apps/platform-api/src/modules/log-knowledge` (#1193, ADR-0107) — owns the `knowledge` schema. Owns the knowledge schema: catalog reads/writes and model/Item reads plus Item writes, contributed to Menu Dispatch. Item ownership, immutable revisions, evidence pointers, assessment events, links and number counter follow ADR-0109. Catalog import staging (steps ①–③, #1195 a: upload route `POST /api/v1/log-knowledge/imports`, `importMap`, `importValidate`, `importDetail`, tables `catalog_import_job/row/resolution`) is implemented and never writes catalog or audit rows; import resolution, apply and the menu paste/apply actions (#1195 b/b3) are implemented; the model Spec tables, reads, draft/publish/reject writes and the TSV text parser are implemented (#1196 a–b2, migrations 0091–0092) and have no screen yet; endpoint/action behavior is owned by docs/architecture/platform-api/api/log-knowledge.md. Reads only its own tables plus the permission check service; imports Menu Dispatch declaration types and MenuActionInvalidError; writes audit through Core's audit service in the dispatch transaction |
| Improvement Items | `apps/platform-api/src/modules/improvement-items` (#1328, ADR-0106 amendment 2) — owns the `improvement` schema (`item`, `item_target`, `item_event`, `item_counter`, migration 0093). Node a ships the three reads `improvement.items`, `improvement.itemDetail`, `improvement.itemEvents` contributed to Menu Dispatch (menu id `improvement-items`) and the `IM-<n>` allocator (its own `item_counter` table through Log Knowledge's shared `nextItemNo`); node b adds the item writes and the `improvement.manage` capability (migration 0094); notifications are a later node. Reads its own tables plus the actor display name (`core.actors`, joined on `workspace_id`) and the permission check service; shares the list-param parser with Log Knowledge through `src/lib/list-params/`; behavior is owned by docs/architecture/platform-api/api/improvement-items.md |
| Log Lifecycle | `apps/platform-api/src/modules/log-lifecycle` (#1444 node c) — owns the `log_lifecycle` schema (`development_project`, `development_event` append-only, `validation_round`), the six `logLifecycle.*` reads and seven project/round writes of menu `log-models` (including `roundEvidenceAttach`, manual validation attachments with parent kind `validation_round`, #1451), and the capabilities `lifecycle.project.manage` / `lifecycle.round.manage`. Node e (#1446) adds the append-only `gate_decision` table, the action `gateDecide` (`gate-actions.ts`; capability `lifecycle.gate.decide`, sensitive and session-only) and the Gate history on `roundDetail` / the Gate state on `projectDetail`; it reads the queue tables of its own schema and the Round's evidence links through its own `readRoundEvidenceLinks` port, writes nothing of the queue and no other module's table. Reaches log-knowledge only through its barrel read port `knowledgeLookup` (`getModel`, `getVendor` (#1658), `getSoftware`, `getEffectiveSpecPin`, implemented inside log-knowledge on its own repositories); the model-list read joins `knowledge.equipment_model`/`vendor`/`model_process`/`software_version` directly (a read join, no write, no FK); Node d (#1445) adds the validation request queue: tables `execution_request`, `execution_attempt`, `rule_result`, `rule_result_excerpt`, `queue_settings`, `excerpt_reader`, the evidence side table `rule_result_evidence` (#1470) with its barrel read port `lifecycleEvidenceRead` (the log explorer's `logExplorer.evidenceLinks` reads through it only), the request reads/writes of menu `log-validation-requests`, and the token-only worker REST `/api/v1/validation-queue/*` (`worker-routes.ts`; it uses the api-tokens gate through `tokenCallable` and its own scope check, and reads no other module's tables). Reaches log-knowledge only through its barrel read port `knowledgeLookup` (`getModel`, `getSoftware`, `getEffectiveSpecPin`, implemented inside log-knowledge on its own repositories); the model-list read joins `knowledge.equipment_model`/`vendor`/`model_process`/`software_version` directly (a read join, no write, no FK); behavior is owned by docs/architecture/platform-api/api/log-lifecycle.md. Entity Links (ADR-0123, #1466): provides the `validation_round` Entity Link provider (`entity-link-provider.ts`) and the Gate read port `readRoundEvidenceLinks`; owns `round_evidence_ref` (evidence locations handed to a Round, #1474) and exports the write surface `roundEvidenceRefIntake`; `roundEvidenceAttach` writes the 수동 검증 첨부 link through the injected Entity Links service `createNoManagedSystemLink` in its own transaction (reads links through the entity-links barrel and attachments through the attachments barrel, never their tables) |
| Log Explorer | `apps/platform-api/src/modules/log-explorer` (#1467 node a, ADR-0119) — the `SourceReadPort` types, the server guard (limits, AbortSignal, time budget, code-only errors), pure domain functions (EvidenceRef, limits, time-reversal marker, signed request-bound page cursor), the synthetic fixture adapter (dev/test only), the reusable adapter contract suite and (#1469 node c) the four `logExplorer.records|window|parsed|periods` menu-query reads with the capability `explorer.source.read` and the `core.audit_log` event `explorer.source.read` (body-free). (#1472 node f) token scopes `explorer.source.read|export|investigate`, the daily body budget and export/usage counters (existing `core.rate_limits`, counters only), the streamed `POST /api/v1/log-explorer/export` REST, the audit event `explorer.export` and the admin read `logExplorer.usage`; it asks `api-tokens` only the injected `tokenActive(tokenId)` check. It reaches `core` only to write that audit row and `permissions` only through `checkService`. No schema, repository or migration yet (node b). Wire shapes are `@ap/contract-schemas` `v0`. Stores no source text; reaches log-lifecycle only through a future read port (`lifecycleRead`). The production graph must not contain the synthetic adapter (`log-explorer/__tests__/production-graph.test.ts`) |
| Log Rules | `apps/platform-api/src/modules/log-rules` (#1491 node R-a, #1492 node R-b, #1494 node R-d) — owns the `log_rules` schema (`catalog_report`, `rule_set_revision`, `rule`, `rule_target`; insert-only), the token-only `POST /api/v1/validation-catalog/report` and the capability `validation.catalog.report` (token scope only, never a human session). Also the read-only catalog reads `logRules.ruleSets|ruleSetDetail|rules|ruleDetail|catalogStatus` (#1492 node R-b; Menu Dispatch declarations on the `log-rules` menu, `platform:view`, no write). Stores the Validator's catalog snapshot as identifiers, short text, support level and declared targets; no rule body column exists. Node R-d adds the read-only `logRules.coverage|coverageSummary` and `RuleCoveragePort` (`getCoverage`, `resolveRuleSetRevision`; no consumer yet, R-f). Reaches log-knowledge only through the barrel read port `knowledgeLookup.listEffectiveRequirements`; no write, no schema change; behavior is owned by docs/architecture/platform-api/api/log-rules.md |
| Log Explorer | `apps/platform-api/src/modules/log-explorer` (#1468 node b) — owns the `log_explorer` schema (`investigation`: sample set or Round reference, filters, `EvidenceRef` locations, never a log body), the two `logExplorer.*` reads and five writes of menu `log-explorer`, and the capability `explorer.investigate`. Owner-scoped. Reaches log-lifecycle only through its barrel read port `lifecycleRoundRead` (`getRoundSampleSet`, implemented inside log-lifecycle on its own repositories); `round_id` is a plain uuid, no FK. The knowledge-draft handoff dialog (#1474c) reads owner options through the injected log-knowledge barrel `knowledgeLookup.listModels` / `listSoftware`, and own non-final drafts through `draftEvidenceIntake.listOwnOpen`; no direct knowledge table reads. The Source reads are the node-c read menu `log-explorer`; behavior is owned by docs/architecture/platform-api/api/log-explorer.md |
| Log Datasets | `apps/platform-api/src/modules/log-datasets` (#1477 node D-a) — owns the `log_datasets` schema (`dataset`, `dataset_revision` immutable, `dataset_candidate`), the two `logDataset.*` reads and six writes of menu `log-datasets`, and the capability `dataset.manage`. Node b (#1478) adds `expected_baseline` and the append-only `baseline_event`, the reads `logDataset.baselines`/`baselineDetail`, the actions `baselineDraftCreate`/`baselineUpdateDraft`/`baselineApprove` and the capability `dataset.baseline.approve`; it reads the current effective spec pin ONLY through the log-knowledge barrel port `knowledgeLookup` (`getEffectiveSpecPin`) and the optional Source port, never another module's repository. The sample list parser and digest are log-lifecycle's (`parseSampleSet`, `sampleManifestDigest`, re-exported through the log-lifecycle barrel, not copied); `EvidenceRef` is log-explorer's pure `domain/evidence-ref.ts`. File availability is asked through an OPTIONAL injected `SourceReadPort` (log-explorer type only; production injects none yet, so availability is `unverified`); the module never imports the synthetic adapter or `testing/`. Node c (#1479) adds `regression_suite`, immutable `suite_run`/`suite_run_item`, the reads `logDataset.suites`/`suiteDetail`/`suiteRuns`, the actions `suiteCreate`/`suiteUpdate`/`suiteRun` and the capability `dataset.suite.run`; it registers the execution request of a run item and reads request states ONLY through the log-lifecycle barrel port `lifecycleSuiteRequests` (`SuiteRequestPort`, injected as `deps.lifecycleRequests`), and log-lifecycle never imports log-datasets (the sample list of a suite subject is pinned on the request row). Node d (#1480) adds the comparison/coverage/rerun-diff reads `logDataset.comparison`/`rerunDiff`, the action `reviewLabelAdd` (capability `dataset.manage`) and the append-only `suite_review_label`; the rule results of the latest succeeded attempt are read ONLY through the log-lifecycle barrel port `lifecycleSuiteResults` (`SuiteResultReadPort`, injected as `deps.lifecycleResults`; rule ids, result names and the required flag only). No cross-schema FK (`model_ids`, `source_ref.roundId`, `suite_run_item.request_id` and `execution_request.suite_run_item_id` are plain ids); behavior is owned by docs/architecture/platform-api/api/log-datasets.md |
| Platform Saved Views | `apps/platform-api/src/modules/platform-saved-views` — owns the `platform.saved_view_*` tables (ADR-0099). It serves the platform SDK saved-view surface, while Saved Views below is the feature (FeedbackOps) saved-view surface; the two use different tables (`core.saved_views` vs `platform.saved_view_*`) |
| Platform Address States | The Address States module owns `platform.address_states`, workspace isolation and sliding expiry for short state addresses. [Address States API](../../../docs/architecture/platform-api/api/address-states.md). |
| Platform Share Snapshots | `apps/platform-api/src/modules/platform-share-snapshots` owns `platform.share_snapshots` and decides workspace, expiry, and revoke access ([ADR-0179](../../../docs/adr/0179-share-snapshot-port.md), [API](../../../docs/architecture/platform-api/api/share-snapshots.md)). |
| Saved Views | `apps/platform-api/src/modules/saved-views` |
| Survey | `apps/platform-api/src/modules/surveys` |
| Task Request | `apps/platform-api/src/modules/task-requests` |
| Task | `apps/platform-api/src/modules/tasks` |
| VOC | `apps/platform-api/src/modules/voc` |
| VOC Recommendations | `apps/platform-api/src/modules/voc/recommendations` |
| Pre-submit VOC Peers | `apps/platform-api/src/modules/voc/pre-submit-peers` |
| VOC Cluster | `apps/platform-api/src/modules/voc-clusters` |
| Workspace Settings | `apps/platform-api/src/modules/workspace-settings` |

```text
VOC owns:
- VOC
- VOC Cluster
- reporter-facing VOC status
- public updates

Finding owns:
- Finding
- Evidence Highlight
- Finding comments

Task owns:
- Task Request
- Task
- Milestone as lightweight Task grouping
- Work Initiative / Project execution grouping when introduced after MVP
- internal task status

Survey owns:
- Survey
- Survey Response
- Survey Result

Core owns:
- Workspace
- Actor
- Role Level
- Team
- Managed System Registry
- Customer / Account reference data only if explicitly retained by data contracts
- Contact reference data only if explicitly retained by data contracts; never Reporter identity
- Analytics Area
- Notification concept and shared notification storage contract
- Attachment governance and storage interfaces when shared across modules
- Audit Log

Permission owns:
- Permission Request
- permission decisions
- explicit deny handling
- governed direct capability grants and supported scope policy; no Role Level promotion (FO ADR-0066, implemented #1085)
- selected request detail and explained risk, using authorized source projections

Entity Linking owns:
- relation registry
- link creation
- link visibility enforcement

Dashboard owns:
- action queues
- coverage projections
- missing-link projections

Authentication owns:
- AuthProvider seam (mock and OIDC)
- server-side session issue and revoke
- first-login Actor auto-provisioning
Actor records and Role Level stay Core-owned. Permission decisions stay Permission-owned.

Attachments owns:
- the shared attachment storage seam and its upload/download commands
- filename and MIME allowlist
- the attachment parent kinds (`voc`, `validation_round`, `validation_issue`, `knowledge_item`) and the per-kind read seam (`AttachmentParentReader`, default-deny for a kind without a reader, #1451); each owning module supplies its own kind's reader and calls `linkAttachments` (and `eraseLinkedAttachment` for a delete, #3807 h) from its own write transaction; it also provides the `manual_validation_attachment` Entity Link provider (`entity-link-provider.ts`, no Managed System, readable exactly when the parent kind's reader allows; ADR-0123)
This is the implementation of Core's attachment-governance bullet, not a second owner. Other modules reference attachments; they do not own the storage seam.
Log Lifecycle owns who may read and attach a validation round's Evidence (reader `roundAttachmentParent` and the `roundEvidenceAttach` action) and lists it through the Attachments barrel `listAttachmentsByParent` (and reads parent attachment activity timestamps for `models` sorting through the Attachments barrel `latestParentAttachmentActivitySql`). Likewise it owns who may read and attach a validation issue's person-attached files (reader `issueAttachmentParent` with its read audit, the `validationIssueAttachFiles` action linking through the barrel `linkAttachments`, ADR-0182) and who may delete one (the admin-only `validationIssueDeleteFile`, archiving and requesting the byte erase through the barrel `eraseLinkedAttachment`, #3807 h). It never writes `voc.voc_attachments`; its one direct read is the issue activity read (`readIssueActivity`), which joins an attach event to its attachment row for the file's name and size only (a read join beside the event table's FK, like the screen projections' knowledge joins below).
Log Knowledge owns who may read and attach a 지식 Item's files (reader `knowledgeItemAttachmentParent` with its read audit, the `itemAttachFiles` action linking through the barrel `linkAttachments`, #3808 f) and reads the Item's files through the barrel `listAttachmentsByParent`: the publish-time check of an `attachment` evidence pointer (active files) and the detail's one file read (`readItemFiles`, with `includeArchived`: the Item's active files for `itemDetail.files`, and a cited file's name and whether it is archived). It never writes `voc.voc_attachments`; its one direct read is the activity read (`readItemActivity`), which joins an attach event to its attachment row for the file name and size, scoped to the Item's own files.
VOC owns the read projections of its own attachment links (`selectVocAttachments`,
`selectAttachmentsForComments` in `voc/repo-read.ts`); Attachments does not provide a read projection for them.

Navigation owns:
- the read-only sidebar badge-count aggregation
Navigation does not own Dashboard action queues, domain records, or navigation layout.

Saved Views owns:
- an actor's named list filters for the voc, tasks, task_requests, and findings surfaces
Saved Views does not own the list queries those filters apply to.

Workspace Settings owns:
- workspace-level policy storage and its admin-only API
Consumers read the barrel seam (`getResolvedWorkspaceSettings`, `getResolvedWorkspaceSettingsForUpdate`). Policy behavior stays in the consuming module.
```

The fence above is ownership. The table above it is the directory. They differ where a domain is implemented outside the owner's folder: Core's Managed System Registry, Analytics Area, and attachment governance live in `managed-systems/`, `analytics-areas/`, and `attachments/`; VOC's clusters, recommendations, and pre-submit peers live in `voc-clusters/` and under `voc/recommendations/` and `voc/pre-submit-peers/`; Task's Task Request lives in `task-requests/` and its Milestone in `milestones/`. Authentication, Navigation, Saved Views, and Workspace Settings match in both places.

Core owns the Notification concept and shared storage contract. The
`modules/notifications` directory owns its catalogue, dispatch, delivery job,
and actor-scoped in-app read model; it does not own domain event production.

## Cross-Module Access Rules

```text
- A module may write only its owned tables.
- A module may expose application commands and read interfaces to other modules.
- Cross-system optional relationships use entity_links unless a direct foreign key is explicitly approved.
- Direct cross-system columns such as linked_task_id or converted_task_id are convenience projections, not canonical history.
- Dashboard must not mutate source records directly.
- A row-lock helper is exported by the module that owns the row, from that module's public barrel (`index.ts`). Callers do not import another module's `repo.ts` to lock its rows.
- `lockManagedSystem` is exported from `managed-systems/index.ts`. `lockAnalyticsArea` is exported from `analytics-areas/index.ts`. VOC keeps `selectVocForUpdate` for its own rows.
- `assertActiveAnalyticsAreaForManagedSystem` (lock + exists/scope/archived check) is exported from `analytics-areas/index.ts`; callers do not repeat the check.
```

M7 (cycle-1 review) rejected selecting `core.managed_systems` from inside the VOC repo. The approved read of non-archived Managed System ids for a workspace is `allManagedSystemIds`. That function moved from `core/managed-systems/read-projections.ts` to `managed-systems/read-projections.ts` (#462); the core file is gone. Foreign modules still must not select the table themselves. Callers import `managed-systems/read-projections.ts` directly. The function is not on the `managed-systems` barrel: that barrel loads `managed-system-service.ts`, and `permissions/check-service.ts` importing the barrel cycles. Do not re-export it from the barrel unless that cycle is removed first.

The same read-projections file owns the approved `managedSystemExists` and `allManagedSystemWorkspacePairs` reads. Foreign modules import these reads directly rather than selecting `core.managed_systems`; they are not re-exported from the barrel. It also carries `lockManagedSystem`, the row lock Analytics Areas takes before it registers, updates or archives an area (#4480).

### Approved cross-module surfaces

Another module is reached only through a target explicitly listed in `tooling/architecture/check-boundaries.surfaces.json` (each entry names one module-relative target file without extension, a one-line reason, and optional `typeOnly: true`). The checker uses TypeScript's NodeNext resolution to match each import to the listed source file. A directory import such as `../<module>` qualifies when it resolves to the listed `<module>/index` barrel. An import redirected by `package.json` to another file requires a direct reference to that file and its own entry.

To add a cross-module surface, add one entry `{ "target": "<module>/<path>", "reason": "<one-line reason>" }` (with `"typeOnly": true` for type-only seams) to `tooling/architecture/check-boundaries.surfaces.json` in the PR that introduces its first cross-module caller. Use `<module>/<path>` for `.mts` and `.cts` files as well. Each entry must identify exactly one source file. A missing file or a file without a cross-module caller fails the check. Baseline initialization and shrinkage require a valid surface list with a caller for every entry.

Example: a module that reuses the Menu Dispatch forwarder rules (`normalizeMenuUpstreamBaseUrl`, `MenuUpstreamError`) imports `../menu-dispatch/forwarder.js` and, in the same PR, adds `{ "target": "menu-dispatch/forwarder", "reason": "Shared upstream base-URL and transport-failure rules for menu forwarders." }`. Do not copy the rules and do not grow the baseline for an import a surface entry can approve.

Auth reuses the pure `api-tokens/token-format.ts` `hashToken` function for session-cookie digests (#2016); this grants no token service or repository access.

Importing another module's `repo.ts` or `repo-read.ts` is not a surface. A module reading its own repo, including `voc/jobs` reading `voc/embedding/repo.ts`, is internal.

Log-lifecycle screen projections (#1447) read knowledge model codes/vendor names and software version labels directly for lists and detail metadata; they write no knowledge tables. Existence/active checks for writes continue through `knowledgeLookup`.

The log-knowledge barrel read port `knowledgeLookup` (`getModel`, `getSoftware`, `getEffectiveSpecPin`, `listModels`/`listSoftware` for lifecycle and explorer owner pickers, and `listEffectiveRequirements` for log-rules, #1493) is an approved read surface; it takes a caller-verified workspace and applies no permission itself; object access (#1504) requires the trailing `viewerActorId` (api/log-knowledge.md «Read port: effective requirement keys», «Object access»). The same barrel exports the object-access surface the other knowledge-adjacent modules use: `Viewer`/`viewerOf`, `ref`, `visibleModelSql`, `visibleSoftwareSql` and `lockOwnerAccess` (#1504, #1594); a new read or write there takes a `Viewer` and goes through them.

The eqv module's Sample Window import (`eqv.importSampleWindow`, #1658) reads the uploaded file only through the Attachments service method `readUnlinkedUpload` (`attachments/service.ts`, passed to `eqvContribution` as `uploads`): the bytes of an upload by id, for its uploader only, while it is unlinked, not archived and younger than 24 h; any other case is `null`, so a stranger's upload and a missing one are indistinguishable. eqv never queries attachment tables, and the upload stays unlinked (the purge job removes it after 24 h; the window content is copied into `eqv.sample_window`). Fleet reads the vendor display name through `knowledgeLookup.getVendor` (`{ id, name }`).

The Hub (`log-knowledge`) reads published Layout Revisions through the eqv module's `read-service.ts` (`getPublishedRevision`, `listPublishedRevisions`, #1656): the caller passes a verified workspace and owns the permission (the Hub model ACL, no `eqv:view`); the Hub stores only its pointer (`knowledge.model_topview_link`) and never imports an eqv repository (docs/architecture/platform-api/api/eqv.md «Read service for other modules»).

The knowledge intake also exposes the read-only `listOwnOpen` projection for the explorer handoff dialog (#1474c): caller-owned non-final drafts, title/owner/count/version only, no proposal body or pointers.

The two evidence-location intakes are approved write surfaces for `log-explorer` (#1474; called by `logExplorer.evidenceHandoff`, `log-explorer/investigation-handoff.ts`): the log-lifecycle barrel's `roundEvidenceRefIntake` and the log-knowledge barrel's `draftEvidenceIntake`. They are service functions called inside the explorer's own transaction; the receiving module alone writes its tables, re-judges the actor's right (`lifecycle.round.manage`, `knowledge.draft.create`) and the target, and never imports `log-explorer` (each declares its own structurally identical input type; docs/architecture/platform-api/api/log-lifecycle.md «Evidence locations», docs/architecture/platform-api/api/log-knowledge.md «Evidence intake»).

These imports are read surfaces, not repo bypasses, and the repo-import lint must leave them alone: Surveys importing `findings/authorization.ts`; Dashboard importing `findings/authorization.ts`, `surveys/authorization.ts`, and the VOC barrel's reader contract types (`voc/read-contract.ts`).

Wrapping the cross-module `repo.js` imports and adding the `check-boundaries.mjs` rule was #480. `tooling/architecture/check-boundaries.mjs` header rule 6 (`kind: 'cross-module-repo-import'`) now rejects any import of a foreign module's `repo*.js` and fails closed with no baseline. This document does not list those call sites. `allManagedSystemIds` stays a direct `read-projections.ts` import until the barrel cycle above is gone. Rule 7 (`outside-voc-imports-voc-jobs`, #517) rejects imports of `modules/voc/jobs/*` from outside VOC; reach job behavior through the VOC barrel (`enqueueReleasedTaskReviewCandidates`, `registerVocJobs`). Rule 9 (`foreign-test-seed-helpers`, #517, widened in #574) rejects any import of another module's `__tests__/_seed-helpers`; helpers shared across modules live in `src/test-support`.

Rule 12 (#1642, tightened in #4031) enforces these surfaces: a non-test import from one module into another must land on an entry in `tooling/architecture/check-boundaries.surfaces.json` (respecting `typeOnly: true`, as on `dashboard/recorder`, whose runtime exports stay off-surface). Names and `core/*` do not auto-approve anything, and stale surface entries (deleted files or targets no other module imports) fail. Existing off-surface imports are frozen as exact `importing file -> target file` pairs in `tooling/architecture/check-boundaries.baseline.json`; a new pair fails, and so does a pair that no longer exists. After removing an import, run `pnpm --filter @ap/platform-api-ops check:boundaries -- --shrink-baseline` to delete its line (it never adds one). The baseline may only shrink, and the checker enforces it against git history: with `git merge-base ${FEATURE_LINT_BASE:-origin/main} HEAD`, any pair present in the tree's baseline but not in the merge-base's fails, and so does a baseline file the merge-base has but the tree lacks. A pair that must be added needs a commit in `<merge-base>..HEAD` with the trailer `Boundary-Baseline-Growth: #<issue> <reason>`. The comparison is skipped on `push` and manual `workflow_dispatch` runs (a squash commit loses the PR commits' trailers; pull requests are the gate) and runs on every other event; an unresolvable base fails under `CI` and is skipped with a note locally.

Rule 14 (module direction, #4464): `serverModules` in `tooling/architecture/owners.json` gives each backend module a role and each role the roles it may import. A non-test import of another module (by value, `import type`, `import()`, directory specifier or re-export) fails when the role of the target is not allowed, and a surface entry does not excuse it. Move the dependency, or correct the module's role in `owners.json` if the role is wrong.

The same rule covers the feature shared package (#4466): a role's `allow` names the `@ap/feature-shared` entries it may import. `server-platform` and `server-mixed` get only `/core` (`packages/feature/shared/src/core/`, platform vocabulary), never the barrel or `./enums`, which hold every product's definitions. `src/lib/` and a `db/schema/*.ts` file with a table of a `server-platform` module follow `server-platform`; the schema files' owners come from the Rule 13 list, and those files have no baseline.

`permissions` and `platform-port` are `server-platform`: authorization and the platform port are platform duties that nearly every module imports. Their own imports of product modules (`permissions` → `dashboard`, `notifications`; `platform-port` → `attachments`) are recorded rule 14 rows to remove, not reasons to widen the role. This is reversible: changing the two roles back only swaps the recorded rows.

Rule 15 (source import cycles, #4464): the non-test source files of `apps/platform-api/src` get no new import cycle. Files that import each other by value and a set that closes only through `import type` are reported and recorded apart; lazy `import()` is not an edge. Type-only is read from the syntax (`import type`, `type` specifiers), so write type imports that way.

Rules 14 and 15 freeze today's findings in `tooling/architecture/check-boundaries.graph-baseline.json`: one `direction: <file> -> <module> (<role> -> <role>)` row per edge and one row per cycle listing its files. The Rule 12 baseline handling applies (new rows fail, stale rows fail until `--shrink-baseline`, merge-base comparison, the same `Boundary-Baseline-Growth` trailer). A cycle inside a recorded one is not growth, so breaking part of a cycle needs no trailer; a file joining a recorded cycle, or a type-only cycle becoming a value cycle, does.

Rule 17 (core definitions, #4466): a non-test file under `packages/feature/shared/src/core/` imports no feature shared file outside that folder, by relative path or by the package's own name, by value or by type. No baseline. The core entry's boot test (`entrypoints/__tests__/artifact-boot.integration.test.ts`) emits the core build with `tsconfig.core.json` into `build/core-boot-<random>/`, boots it, and keeps the list of product files in it empty. It reads three lists: the scripts in the coverage record Node leaves when that boot exits, including those inside workspace packages (a recorded file must belong to that output, another workspace package or an installed dependency); the source of every emitted file; and every workspace package file an emitted file names in an import, also a lazy one. It trusts the coverage record: product code that runs after the server stops its own coverage, or in a worker or child process that leaves no record, is not seen, and the record is not checked to come from the booted process alone. A literal `require()` is resolved as an `import`; the core uses it only for installed packages, which are left out. It also does not see a computed import that runs only after boot, what a lazily imported package file imports itself, a JSON file, or a type-only import of a product package. It judges a workspace package's file by its package and path, not by the sources compiled into it (`@ap/contract-schemas`).

Rule 16 (ownership, #4464): every package manifest, workspace member and source folder has exactly one owner row in `owners.json`, and its dependencies, peer declarations, manifest fields and export subpaths stay inside the owner's role. `pnpm gen:menu` writes the row of a generated package.

In CI, `tooling/architecture/check-gate.mjs` also prints what a change newly allows (role, `allow` entry, surface, baseline row, owner) to the job summary. The policy files are reviewed as JSON diffs; printing never fails the job.

When adding or changing a checker rule, add a focused fixture case in `tooling/architecture/check-boundaries.test.mjs` for that rule; run it with `node tooling/architecture/check-boundaries.test.mjs` because `pnpm check:boundaries` runs only the checker. Rule 10 rejects raw SQL references to `core.managed_systems` and `core.analytics_areas`, and imports of the owner tables' Drizzle symbols (`managedSystems`, `analyticsAreas` from `db/schema/core`), outside their owner modules; tests and migrations are excluded, and `src/test-support` is also barred from importing those symbols.

### Table ownership

Rule 13 (#4031) checks non-test files under `apps/platform-api/src/modules/`. It uses the pinned TypeScript and Drizzle declarations to identify relations and builder methods. Setup fails if the required Drizzle declarations or typed database members cannot be resolved.

- **Inventory.** Every relation exported by `db/schema/*.ts` must have exactly one entry in `tooling/architecture/check-boundaries.schema-owners.json`. The checker rejects stale entries and unknown owning modules. It keys tables by the qualified name in their Drizzle type, including tables made with custom factories. Drizzle's view type omits the schema, so the checker matches views by relation name and rejects duplicate view names. Entity Links owns the updatable view `core.entity_links_app`; a product that joins it to its own table keeps that query in its own module (VOC's `voc/link-queries.ts` and `voc/recovery-read.ts`), because the view is a shared read below and Entity Links may not name a product table.
- **Imports.** A module may bind a relation it owns, a relation in `sharedReads`, or a relation with a frozen import pair. Each shared read needs a one-line reason. The checker covers named, namespace and type-only imports and re-exports, including the schema index. On a Drizzle handle, `db.query.<key>` and `db?.query.<key>` count as imports of the relation behind that key in the handle's full schema. Literal bracket access follows the same rule.
- **Builder writes.** A Drizzle `insert`, `update`, or `delete` with a typed table argument requires ownership, a frozen write pair, or a permanent write exception.
- **Raw writes.** The same write policy applies to any string or template literal spelling `INSERT INTO`, `UPDATE`, `DELETE FROM`, `MERGE INTO`, or `TRUNCATE [TABLE]` followed by a qualified relation name or a template interpolation with a Drizzle relation type. This scan runs regardless of where the literal appears.
- **Lists.** `tooling/architecture/check-boundaries.schema-baseline.json` freezes existing off-owner access by repository-relative source file, access kind and qualified SQL name. Remove the pair and update `total` when the last matching access in that file goes away. PR CI rejects new and stale pairs. The Rule 12 commit trailer does not authorize growth. Permanent exceptions live in `writeExceptions` with a module-relative file, qualified write target, and one-line reason. Core owns `core.actors`, and `auth/session-service.ts` has a write exception for first-login provisioning and login-claim refresh (FO ADR-0006).

The checker has these limits.

- When a function writes a table it received as a parameter, the call that passes the table is always charged as the write, whatever the parameter's type or the expression around it at the write site, also through nested helpers (#4483). The write site is still charged for the tables its type names. A helper that narrows a shared table before writing is therefore refused at the caller: write the helper's own table by name instead of the parameter. The checker does not follow a table wrapped in an object, destructured or copied to a variable inside the helper, a helper reached only through an interface or a local alias (`const rename = write`), or recursion that passes the table in another parameter position. `lib/tombstone/row-move.ts` takes wrapped tables; all its current callers pass owned ones.
- The checker identifies a Drizzle `alias()` by its alias name (with the underlying table's schema) rather than the aliased table's name: a write through an unregistered alias passes, and an alias whose name matches another relation in that schema gets that relation's rules.
- A name-transforming `pgTableCreator` is keyed by the typed table name. The checker cannot match a qualified raw SQL write to the renamed table. Current schemas use no such factory transforms.
- The literal scan skips unqualified targets, names built at runtime or through `sql.identifier` or `sql.raw`, a target separated from its verb by a SQL comment, and the second and later targets of `TRUNCATE`. These raw write forms are absent from current modules.
- Raw SQL reads and the shape of reads using shared or frozen relations are outside Rule 13. Rule 10 continues to protect the two Core owner tables.
- The import check charges a flat re-export of a table under another name. An object wrapping the table is outside the import check. Passing a value with that table's type to a Drizzle builder still triggers the write check.
- Actor row and column policy is outside the boundary rule. `auth/__tests__/oidc-flow.integration.test.ts` pins the Role Level for first-login provisioning.
- A non-SQL string spelling a foreign write also fails. Reword the string or use a reasoned exception. Current modules contain no such string.

### State write paths (#4031)

Route guarded state transitions through the approved writer for that transition so its checks run on every write. The [state write boundary test](../src/__tests__/state-write-boundary.test.ts) lists the covered columns, approved writer files and exceptions. [#4185](https://github.com/hjung3113/analytics-platform/issues/4185) tracks deferred coverage and reopening conditions.

### VOC detail follow-up read (#1225)

VOC owns `read-projections.ts:vocFollowUpRootsSql`, the canonical presence-root
SQL shared by list/count/grouped-count and the detail trail.
VOC Clusters owns `read-projections.ts:readVocClusterMemberships` for provenance.
Entity Links declares the port `VocFollowUpReader` (`entity-links/ports.ts`: root
links, Cluster memberships, whether the actor may read a Cluster) and imports no
product. VOC implements it in `follow-up-reader.ts` over those projections and the
Finding read scope, and server composition passes it in as a required dependency.
Entity Links' `readVocFollowUp` composes the port with its own
canonical links and registered providers, using the supplied transaction for
post-write hydration. It serializes each disclosed edge using the existing
visibility evaluator; its command-only Cluster evidence edge does not expand
the generic Entity Links list/create registry. No cross-module write is added.

### Transactional recovery projection seams (56-H)

The injected transaction interface is `RecoveryRecorder` in `src/db/recovery-recorder.ts`; Dashboard's
`recorder.ts` implements it and re-exports its types to product modules. Source factories
capture independent owner truth before mutation and finalize it after all owner/link writes
inside the idempotency miss path. `truth.ts` composes leaf `recovery-read.ts` predicates from
VOC, Findings, Tasks, Permissions and Surveys, Entity Linking's `readRecoveryDependencies`,
and VOC Clusters' `readClusterRecoveryMembers`. It never imports a source command factory
through a runtime barrel or enforces the acting Actor's disclosure scope as transition truth.

Recovery writers first acquire the transaction-scoped workspace advisory lock via
`db/recovery-command-lock.ts` (`hashtextextended('recovery-command:' || workspaceId, 0)`),
before idempotency, owner row, response or recovery identity locks. This includes source/status
commands, ordinary link create/detach, Task Request creation, Cluster conversions/link/unlink,
private Survey outcome commands, approved-excerpt attachment and discovery/reconciliation. It also covers VOC
creation, saved-recommendation confirmation, Permission Request creation and each per-VOC transaction of a Cluster bulk public update.
Nested recorder seams call `requireRecoveryCommandLock`, which fails the test run when the owning
command reached the recorder without holding the lock; production still acquires it.
Under that serialization, owner Finding locks precede expanded Finding rows (sorted UUIDs),
then bound response advisory locks (sorted UUIDs), then recovery identities. Response-addressed
Survey commands can lock their response before inserting a new Finding; they hold the same
workspace lock first. Findings' leaf `lockFindingRecoverySubjects` owns expanded row locking;
Survey's `readSurveyRecoveryDependencies` applies it before locking bound responses and returns
only Survey IDs. Captures may reacquire the workspace lock inside the same transaction.
Read paths never acquire it. Recovery writers in one workspace serialize until commit/rollback,
a deliberate throughput tradeoff for the single-workspace MVP (~5k VOCs/5k Tasks over five years).
Capture remains before domain mutation and finish after the last link write;
response IDs stay inside Survey.
`surveys/recovery-presentation.ts` owns the private response recorder/reconciler and personal
queue/presentation/history adapter. Findings' response-derived creation and status commands
use that transactional seam; public payloads still require the existing explicit personal gate.
The private reconciler returns only a continuation cursor internally, never a generic response
payload. Recorder writes are limited to the owner's recovery projection tables; domain links,
source audits, decisions and permissions retain their existing owners.

### Evidence inventory source projections (#1106)

Findings composes its own parent/highlight reader with Survey's
`resolveInventorySurveyHighlights` in `surveys/evidence-access.ts` and VOC's
public `readVocEvidenceSources` export. Each hydration batch contains at most 100
local highlights, authorizes its parents and sources in one transaction, and
ends before the next batch. Survey's owner-backed
`read_inventory_highlight_evidence(uuid,uuid[])` locks all batch response UUIDs
in sorted order and refreshes the approval snapshot after lock waits. Finding
summaries and private bindings never enter the inventory read model. Existing
nested readers and attachment commands retain their contracts.

## Core Boundary

Core is intentionally small.

Forbidden:

```text
- Core importing VOC, Finding, Task, Survey, Dashboard, or frontend modules.
- Core owning lifecycle rules for domain objects.
- Core deciding reporter-facing VOC status.
```

Allowed:

```text
- Workspace and actor context
- Role Level vocabulary and actor role assignment
- Managed System Registry and default owner/reviewer inputs
- Analytics Area tree, with each Analytics Area belonging to one Managed System
- shared attachment governance
- Audit log append API
- Notification concept and shared notification storage contract
- shared identifiers and base types
```

Core must not treat Analytics Area as an MVP authorization boundary. Analytics Area
can influence classification, routing hints, and defaults inside its Managed
System, but backend capability checks remain workspace-level for Admins or
Managed-System scoped for Developers.

## Menu permissions (#1667)

A module that gates a menu with a capability declares `{ permission, capability }` in `MenuDispatchContribution.permissions` (`menu-dispatch/types.ts`). The platform port (`bootstrap`, `session-state`, access directory) reads the registry's declarations; it never lists a business module's permission itself. Inside the module, `holdsMenuPermission` (`platform-port/permissions.ts`) judges the module's own permission by capability. See `docs/architecture/platform-api/05-permission-policy.md` §Menu permissions of business modules.

## Entity Link Provider Contract

Each linkable domain module must register a provider. The provider contract lives in `docs/architecture/platform-api/06-entity-linking-contract.md` (Provider Interface) and `apps/platform-api/src/modules/entity-links/provider-types.ts`.

Entity Linking uses providers to enforce:

```text
- workspace match
- source and target existence
- source and target permissions
- summary_visible contracts
- dashboard missing-link queries
```

## Frontend Boundary Rules

```text
- packages/feature/screens/src/ui implements reusable visual and interaction primitives.
- packages/feature/screens/src/features/{home,my-work,voc,findings,voc-cluster,surveys,tasks,cross-system,integration,admin} own route and screen composition.
- Evidence, Coverage, and Links are Integration feature surfaces. Findings is its own feature surface (features/findings/).
- Finding detail composes `FindingDetailPanel` → `FullFindingDetail` → `useFindingDetailController` under `packages/feature/screens/src/features/findings`; shared UI and hooks are under `packages/feature/screens/src/features/cross-system` and `packages/feature/screens/src/lib/cross-system`.
- Analytics Areas, Permission Requests, Managed System Registry, and settings are Admin feature surfaces.
- Frontend features represent UI surfaces for product systems; they do not own domain rules or writes.
- Feature screens compose UI primitives and call typed API hooks.
- Frontend permission states are display hints only.
- LinkedEntityTrail renders permission-limited nodes from backend-provided summaries.
```

`voc-cluster` is a VOC-owned subdomain assembled as a sibling feature folder
(screens under `src/features/voc-cluster/`, with route files under
`src/routes/_authed/voc-clusters/` doing URL/shell wiring only), not a new
top-level product domain.

## Permission close-out seams (FO ADR-0066; #1080 / #1081 / #1085)

Permission writes only its requests/grants/denies. Approval and direct grant share
a Permission-owned grant command. Auth extends its workspace Actor lookup with
an approved recipient lock, exported through its public API; Core owns the latest
Admin-question audit projection, and Workspace Settings supplies the locked policy.
Permission may compose those projections but does not copy foreign-table queries
or mutate Role Level. Source-owner summary authorization remains mandatory.
Home owns requester UI composition; Admin owns review/direct-grant composition.
Shared typed contracts carry server scope options/revisions/risk; neither frontend
nor packages/feature/screens/src/ui owns permission truth or computes risk scores.

Selected Permission context (#1081) uses Auth's public
`findWorkspaceActorDisplay` projection and Core's
`latestPermissionRequestQuestion` audit projection after authorization.
Source summaries go through Permission's own `PermissionSourceSummaryProvider`
registry (`permissions/source-summary-provider.ts`, required by both
`createSelectedReadService` and `createPermissionServices` with no empty default;
built at server assembly from the `voc` and `tasks` providers that
`composition/reference.ts` contributes, or explicitly empty in product-free assemblies; audit label
lookup uses the narrower `createPermissionAdminTargetLabelReader` with no summary
dependency). `voc/permission-source-projection.ts` and
`tasks/permission-source-projection.ts` retain the owner gates and explicit
metadata allowlists, and `permissions` no longer imports `voc` or `tasks`. Unregistered and opaque Survey sources
have no summary and cause no response reads. Permission owns active-deny overlap
and selected risk calculation; collection reads do not invoke selected projections.
Admin-only Permission Request recovery sources use
Auth's public `workspaceActorDisplayNameSql` bounded workspace-matched display-name projection;
it exposes no email/Role Level and adds no per-row application lookup. Actor-independent
Permission recovery truth and discovery do not invoke that display projection.

## Responsibility and recovery seams (FO ADR-0067; implemented)

Core-owned Managed Systems/Analytics Areas export locked transaction-aware routing inputs;
#1090 extends the existing AA lock with `owner_team_id` and consumes the Core-owned
`responsibility-read-projections.ts` team validity input plus the Auth barrel actor lock.
These are validity inputs only; no default resolver or domain assignment lives in Core.
destination VOC/Finding/Task Request/Task application services decide eligibility and write
only owned assignments. Extend `lockManagedSystem`/approved readers; shared contains DTOs,
not runtime resolution. Survey's independent operator rule stays intact.

Dashboard owns identity/occurrence/history/personal presentation projections.
Inject its transaction-aware recorder into relevant source/link commands; approved reads
reevaluate authoritative predicates and same-transaction transitions are deduplicated.
Avoid runtime cycles through command barrels; Core never imports domain/Dashboard commands.
Generic GETs write no projection/source state. Existing pg-boss handles discovery/reconciliation.
Survey owns response decisions and personal-gated presentation/history adapter; Dashboard
may reference it without bypassing privacy or duplicating decision state. Integration owns
the shared recovery UI/public seam consumed by Home; full workflows remain on sources.

## Analytics Area report composition (FO ADR-0069; backend/shared #1078)

Dashboard owns the Area report read composition. VOC/Finding/Task/Survey own authorized
source-list and grouped count predicates; Survey owns its safe Survey-level follow-up batch projection.
Analytics Areas and Managed Systems own batch metadata lookup for authorized referenced UUIDs including
archives. Read exports are owner seams, not foreign repository/table bypasses.
Integration owns the Coverage Area tab; Admin owns catalog maintenance only. Source repair commands,
entity-link visibility and canonical recovery resolution keep their existing owners. Report reads never
mutate sources or create report-specific assignment/resolution state.

Owner barrel exports added by #1078:

- Findings: `actorFindingListScope` (the same elevated role + per-system `canReadFinding` decisions
  used by `/findings`), `countGroupedFindingsForReport` (canonical execution/recovery predicates).
- Tasks: `actorTaskListScope` (the same elevated role + per-system `checkFindingManage` decisions
  used by `/tasks`), `countGroupedTasksForReport` (list predicates and DB UTC `as_of_date`).
- Surveys: `countGroupedSurveysForReport` (authorized MATERIALIZED fence and the existing
  aggregate-only `surveyFollowUpStateLateral`; Survey-grain, no personal audit).
- VOC: existing `VocGroupedCountReader.countGroupedVocs`; no new projection or predicate.
- Analytics Areas: `readAnalyticsAreaMetadata(db, workspaceId, ids)` returns
  `{ id, managed_system_id, name, archived }`, including archived referenced UUIDs, without locks.
- Managed Systems: `readManagedSystemMetadata(db, workspaceId, ids)` returns
  `{ id, name, archived }`, including archived referenced UUIDs, without locks.

The report calls one grouped query per domain and two batch metadata queries, with no Area argument
or per-record read. Owner list-scope enumeration and memoized point checks are bounded by Managed
Systems; availability is checked across the union even when an owner has no records in a System.
Metadata inputs come only from authorized grouped results, never catalog enumeration.

## Survey provenance and Evidence composition (FO ADR-0064)

Protected provenance is implemented by #739/#740, with #1109 attachment extensions:
Finding retains
Finding/highlight lifecycle and counters; Survey owns protected
response/approval/text extensions and authorized batch projections. Foreign
modules reach those bindings only through the Survey application seam. Entity
Links owns canonical link mutation, including the narrow Survey definer; Core
keeps append-only audit APIs, with raw app audit reads revoked at cutover.

Integration's Evidence route consumes backend-composed authorized
DTOs, never private provenance/link/audit joins. FO ADR-0065 assigns Findings as composition owner for
`GET /evidence-highlights` and `GET /evidence-highlights/:id`. UI ownership grants
no Survey/Finding mutation ownership. #816 reuses the approved Survey projection
and Finding-owned attachment command rather than granting personal-response
access to safe result readers.

## Cluster suggestion and draft-preview ownership (FO ADR-0068; suggestions shipped #1097, preview shipped #1099)

VOC owns the non-domain suggestion lifecycle, generation job/cursor/caps and
paid-preview ledger/budgets/cleanup (#1097 suggestions and #1099 preview implemented); subdirectories are
`apps/platform-api/src/modules/voc/cluster-suggestions/` and
`apps/platform-api/src/modules/voc/similarity-preview/` (shipped #1099). They are not a generic Core
AI service. VOC Clusters alone writes its existing Cluster/member tables through
exported application commands, called only on human suggestion confirmation.
Automatic generation calls no Cluster mutation service. Saved recommendations
and shadow measurements remain separate. Workspace Settings owns the shipped
`voc_cluster_suggestions_enabled` policy; VOC consumes its exported resolved
settings seam. Managed Systems exports `lockLiveManagedSystemForShare` and
`managedSystemIsLiveSql` through its read projections for generation/C6.
No foreign repository imports.

2026-10-14 FO ADR-0068 concurrency amendment (#1097): all suggestion writers
acquire workspace recovery first, serializing with unchanged manual/saved
membership and permission commands. They do not add suggestion locks to those
existing paths. Reacquisition by Cluster commands is allowed in the transaction.

| Writer | Lock sequence |
| --- | --- |
| Generation | recovery → suggestion advisory → settings FOR UPDATE → active MS FOR SHARE → VOCs FOR SHARE (UUID order) → suggestion rows |
| Confirm | recovery → authorization → idempotency → suggestion advisory → MS FOR UPDATE → VOCs FOR UPDATE (UUID order) → suggestion row → Cluster commands |
| Discard / restore | recovery → authorization → idempotency → suggestion advisory → MS FOR UPDATE → VOCs FOR SHARE (UUID order) → suggestion row |

This avoids the generation/settings → manual createCluster/MS/actor-FK →
permission approval/recovery/actor/settings cycle. Restore adds C6/cap/disjoint
checks; confirm/restore never lock settings. Permission checks precede replay;
confirmation's injected per-transaction Cluster factory retains recoveryRecorder.

Frontend `features/voc-cluster/` owns suggestion review on `/voc-clusters`,
`features/voc/` owns optional preview on the create screen and Admin owns the
opt-in on `/admin/settings`. No new shell, top-level feature or domain route is
needed. Shared response/detail/audit schemas have no runtime permission logic.

## Responsibility diagnostic seam (#1089)

Core's Managed System module exports `recordResponsibilityDefaultFailure` from
`managed-systems/index.ts` and extends `lockManagedSystem` with owner/reviewer defaults.
Source commands may consume these transaction-aware inputs and append safe failed-rule
observations through the explicit seam; they own eligibility, routing, permissions and
assignment writes. No runtime Core-to-source or Dashboard import is introduced. The
Admin-authorized diagnostic read is specified in `docs/architecture/platform-api/api/core.md`; creation-time callers
remain #1090/#1091. Diagnostic inputs carry no private candidate or source identity.

### #1109 approved Survey excerpt selection and attachment

Survey's `createSurveyEvidenceCandidates` exposes the safe candidate read through
its service. `resolveSurveyAttachmentSelection` is the approved cross-module source
resolution seam: callers first authorize their target, then Survey locks settings
and the response and rechecks source read, active approval and result suppression.
It returns the existing internal response evidence subject, never a public response
identifier or personal result payload. `resolveExcerptResultAudience` shares actual
response/question suppression between candidate preview and submit without audited
personal Results calls.

Finding's `attachSurveyEvidence` owns the transaction, target authorization, public
null-body highlight, count, audit and metadata-only idempotency response. Survey's
existing `recordSurveyHighlightBinding` owns the protected approval snapshot.
Entity Links' existing `createSurveyFindingLink` owns the canonical active internal
`evidence_of`; the 0066 extension verifies the private attachment witness. These
seams do not grant source modules ownership of Finding writes or change inventory
and personal Results/creation contracts.

### Task responsibility routing inputs (#1091)

Task Request and Task share the Task-owned `tasks/responsibility.ts` destination resolver.
It consumes `managed-systems/index.ts` locked defaults/diagnostics, Auth's public Actor lock,
Finding's public authorization and `analytics-areas/index.ts` locked owner-team input.
The scoped Auth actor list uses an injected Task reader to check conversion
authority and evaluate the same assignment rule with a batched Permission snapshot.
Core's `core/responsibility-read-projections.ts` exports `findResponsibilityTeam` for transaction-aware
same-workspace active-team input; destinations retain eligibility and all assignment writes.
The Analytics Area lock preserves its prior signature and adds `owner_team_id` for both
source workers. Cluster has no direct Area and no member-derived rule.

### Managed System preview parent projection (#1099)

`managed-systems/index.ts` exports `readManagedSystemState(db, workspaceId, id)`:
non-locking ID/archive state within the workspace, for draft-preview parent
validation and Task assignee candidate target lookup. It grants no candidate
read permission; VOC resolves scope via `actorReadScope` and uses
`similarVocVisibilityPredicate` for every candidate read.

### Finding execution projection after generic detach (#1174a)

Entity Links declares the injected type `FindingExecutionReconciler`
(`entity-links/ports.ts`); Findings implements it as `reconcileFindingExecution`,
exported from its public barrel. Server composition injects
it into Entity Links; generic detach calls it after the canonical
`finding -> task requested_task` link update and before recovery finish, inside
the same transaction under the workspace recovery lock. The seam locks the
Finding and clears its convenience `linked_task_id` only when no active Task
`requested_task` link remains. Entity Links owns links; Findings owns its table.
Finding link-task reads active canonical links through the Entity Links command
read seam before deciding no-op, conflict or insertion. Task Request execution
predicates and existing command permissions remain unchanged.
