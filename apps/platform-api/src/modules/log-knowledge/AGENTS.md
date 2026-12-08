# log-knowledge module

## Invariants

- The caller passes a verified workspace; the port decides no permission — the caller owns the entry permission. Object access requires the trailing `viewerActorId`: a model or SW version hidden from that actor answers like a missing one. Every caller, including a system Actor, passes the viewer.
- Every statement is scoped to `workspace_id`; reads `knowledge.*` only; writes nothing.
- A derived pin and the data computed with it come from one read under `lockModelChanges`, never from two separate calls. Keep callers aligned with the required viewer argument (log-lifecycle and log-rules use the same barrel).
- **LKN-01** · `apps/platform-api/src/modules/log-knowledge/knowledge-lookup.ts` · Keys are used exactly as stored: a key containing `/` makes a requirement key ambiguous, and the port answers `ambiguous_key` instead of returning it · a guessed key would attach rules to the wrong requirement · check: `apps/platform-api/src/modules/log-knowledge/__tests__/requirement-keys.integration.test.ts`
- **LKN-02** · `apps/platform-api/src/modules/log-knowledge/knowledge-lookup.ts` · A spec pin and the requirement keys come from one read: a change committed while the read waits on the model lock appears in both · two separate calls could pair a pin with the keys of another revision · check: `apps/platform-api/src/modules/log-knowledge/__tests__/requirement-keys.integration.test.ts`
- **LKN-03** · `apps/platform-api/src/modules/log-knowledge/repositories/search-analyze.ts` · A bulk write (import apply pass that saved rows, completed backfill generation, generation switch, retired-generation purge) refreshes the search tables' statistics once after it commits, outside its transaction and time-bounded, and a refresh failure leaves the committed write and its result intact · stale statistics after a bulk load make the planner rescan the workspace for every row, and a failed refresh must never undo or fail an import · check: `apps/platform-api/src/modules/log-knowledge/__tests__/search-analyze.test.ts`
- **LKN-04** · `apps/platform-api/src/modules/log-knowledge/repositories/item-comment.ts` · Comment writes lock the owner chain and Item for share and rejudge visibility after waiting. Append the comment and its audit without touching the Item version, updated timestamp or search outbox · a comment must leave open revise and assess forms valid · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-activity.integration.test.ts`
- **LKN-05** · `apps/platform-api/src/modules/log-knowledge/item-comment-actions.ts` · An Item comment goes through `commentSecretField` (`lib/rich-content/comment-secret.ts`), the same secret rule as a validation issue comment (LLC-15): the plain text before and after control characters are dropped, and every stored document string. A refusal writes no comment, audit or receipt row · a pasted token would be shown to every Item reader · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-activity.integration.test.ts`

- **LKN-06** · `apps/platform-api/src/modules/log-knowledge/item-attachment-actions.ts` · A 지식 Item file is an attachment with parent kind `knowledge_item`. `itemAttachFiles` takes the Item write right (`knowledge.item.publish`, the other Item writes' gate), the comment's lock and visibility re-judgment (LKN-04) and refuses an archived Item; it links 1–10 of the caller's data-file uploads through the Attachments barrel `linkAttachments` and writes one `attached` row per file in `knowledge.item_attachment_event` (insert-only), all in one transaction with concurrency `none`: no Item version, updated timestamp or search outbox change. Any refused id rolls the call back · the attach record must not diverge from the link, and an attach must leave open revise and assess forms valid · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-attachments.integration.test.ts`
  - Download is judged by `knowledgeItemAttachmentParent` (`attachment-parent.ts`, registered in `server.ts`): `platform:view` and `visibleItemSql` in the actor's workspace (an archived Item's files stay readable), never VOC, Round or issue rights. Its `recordRead` writes the body-free `attachment_read` audit; only the Attachments service calls it (ATT-12), never this module.
- **LKN-07** · `apps/platform-api/src/modules/log-knowledge/repositories/item-publish.ts` · An `attachment` evidence pointer (ADR-0109 개정) names a file of the same Item: every publish (create, revise, draft approval) checks in its transaction that it is an active file linked to that Item with the stored SHA-256 (`attachmentEvidenceErrors`), so a new Item cannot carry one and a pointer carried into a new Revision is checked again. Its value rules (owner `platform`, attachment id, hash, row span) are `domain/item-input.ts` · a pointer must never name another Item's file or a file that changed · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-evidence-attachment.integration.test.ts`

## Draft evidence intake

- `draftEvidenceIntake` (barrel, `draft-evidence-intake.ts`) lets the log explorer create a `needs_check` draft or append pointers to the caller's own draft inside the explorer's transaction. It runs the same cores as the draft actions (`draft-core.ts`) — change draft rules there, not in two places.
  - Denied right = `['target'] forbidden`; `unresolved` pointers are refused; a hash mismatch is marked `[해시 불일치]` ("hash mismatch") on the note; pointer mapping is `domain/evidence-intake.ts`. The module never imports `log-explorer`.

## Top View pointer

`knowledge.model_topview_link` points a model — from a start SW, or as the model default — at a published Layout Revision of the `eqv` module; the Hub owns the pointer only. The document is read through `eqv/read-service.ts` (approved surface), never by importing an eqv repository. Reads follow the Hub model ACL (no `eqv:view`); link and unlink are `knowledge.catalog.manage`, versioned per (model, start SW) row by the opaque token `<linkId>:<version>` (a start SW the actor cannot see answers like an unknown one), audited as `knowledge.model_topview.linked|unlinked`. Resolution: greatest start-SW `release_order` ≤ the target's, else the model default, else unlinked. Contract: `docs/architecture/platform-api/api/log-knowledge.md` «Model Top View pointer».

## Object access

- One rule, one place: `domain/access-visibility.ts` (pure) and `repositories/access-visibility.ts` (SQL: `visibleModelSql`, `visibleSoftwareSql`, `visibleItemSql`, `canSee*`, `lockOwnerAccess`). Never write a second copy of the rule; a new read or write that reaches a model, SW version or Item (or a row that names one) takes a `Viewer` and goes through these.
- A hidden object is not found: same outcome as a missing id (`data: null` / empty page / `not_found` field error). No name, count, version or id of a hidden object in a list, total, count, error text or audit detail of another actor.
- Lock helpers take a `Viewer` and return null / not found when hidden; their callers pass `viewerOf(actor)`.
- Managing (`access-actions.ts`, `access-endpoints.ts`, `repositories/access-write.ts`) is judged by `knowledge.access.manage`, not by visibility, and is where access changes enter the search outbox (`setAccessMode`, `insertRule`, `revokeRule`).

## Item activity

- Changes to activity ordering, cursor binding or entry shapes follow the [Item activity API](../../../../../docs/architecture/platform-api/api/log-knowledge.md#item-activity-3808).

## Search index

- Derived and rebuildable: `search_document` (one row per Item per generation), `search_outbox` (payload-free «rebuild Item X»), `search_index_pointer`, `search_backfill_progress`. No ACL, excerpt or 지식 근거 ("knowledge evidence") text in any of them; visibility stays a query-time rule (ADR-0124).
- Writers enqueue in the same transaction at the single write functions: `item-write.ts` (`insertItem`, `appendRevision`, `setPublicationState`), `access-write.ts`, `concept.ts` (`reviewMapping`), `catalog-write.ts` (`updateRow`, `setRowActive`); all go through `repositories/search-outbox.ts`.
  - A new write that changes published state, the latest Revision, an owner, a concept mapping or an access rule calls it too.
- The consumer (`repositories/search-index.ts`, jobs in `search-index-jobs.ts`) is a service path: it takes no actor, never reads or writes an access rule, and builds a document only from the source's current values under a per-Item advisory lock.
- Post-bulk statistics refresh (#3441): after a bulk write commits (catalog import apply, a completed backfill drain, a generation switch, or a retired-generation purge — never per single-Item edit), callers invoke `knowledge.analyze_search_tables()` (`SECURITY DEFINER`, migration 0153, `EXECUTE` for `platform_app` only) outside the write transaction. The refresh has bounded lock and statement waits. See [search operations §5.3](../../../../../docs/design/features/log-knowledge-search/README.md#53-재색인롤백searchport-교체).

## Search read

- `SearchPort` (`repositories/search-port.ts`) is candidate generation only and knows nothing about access: the caller hands it an opaque `guard` (the single `visibleItemSql` predicate) that the adapter applies to the Item id inside the statement that produces candidates, counts and suggestions. A new adapter must pass `__tests__/search-port-contract.ts`.
  - Never add an unfiltered count, autocomplete or candidate path.
- `repositories/search-read.ts` is the pipeline (interpret → port → live display → related count); display values come from the latest Revision and the Item row at read time, never from the index.
  - Query interpretation is `domain/search-query.ts` (pure): direction only from the explicit relation or a closed operator between two Event tokens. Concept expansion reads confirmed `equivalent` mappings of models the viewer may see only.
- No exact total anywhere in the answer; the query text is never logged or audited. Contract: `docs/architecture/platform-api/api/log-knowledge.md` «Knowledge search».
