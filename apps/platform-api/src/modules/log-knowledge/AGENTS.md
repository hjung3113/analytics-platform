# log-knowledge module

API: [Log Knowledge](../../../../../docs/architecture/platform-api/api/log-knowledge.md).

## Invariants

Quoted sections are in the API contract.

- Call the Knowledge Lookup port with a verified workspace and the required viewer, including from log-lifecycle and log-rules. Picker visibility: [LRL-15](../log-rules/AGENTS.md#invariants). Item files: [ATT-10/12/14/15](../attachments/AGENTS.md#invariants).

- **LKN-01** · `apps/platform-api/src/modules/log-knowledge/knowledge-lookup.ts` · Preserve exact keys; return `ambiguous_key` for slash-bearing keys. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/requirement-keys.integration.test.ts`
- **LKN-02** · `apps/platform-api/src/modules/log-knowledge/knowledge-lookup.ts` · Read the pin inputs and requirement keys under one model lock. Include changes committed during the wait in both to avoid pairing keys with a different effective spec. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/requirement-keys.integration.test.ts`
- **LKN-04** · `apps/platform-api/src/modules/log-knowledge/repositories/item-comment.ts` · For comment writes, see “Item comments”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-activity.integration.test.ts`
- **LKN-05** · `apps/platform-api/src/modules/log-knowledge/item-comment-actions.ts` · For comment secrets, see “Item comments”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-activity.integration.test.ts`
- **LKN-06** · `apps/platform-api/src/modules/log-knowledge/item-attachment-actions.ts` · For file attach, see “Item files”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-attachments.integration.test.ts`
- **LKN-07** · `apps/platform-api/src/modules/log-knowledge/repositories/item-publish.ts` · For attachment evidence, see “Item files”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-evidence-attachment.integration.test.ts`
- **LKN-08** · `apps/platform-api/src/modules/log-knowledge/repositories/item-comment-references.ts` · For row citations, see “Item comment row references”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-references.integration.test.ts`
- **LKN-09** · `apps/platform-api/src/modules/log-knowledge/item-attachment-actions.ts` · For file delete, see “Item files”. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/item-attachments.integration.test.ts`
- **LKN-03** · `apps/platform-api/src/modules/log-knowledge/repositories/search-analyze.ts` · Follow Search index order below. This check asserts import finish before refresh. Backfill, switch and purge checks cover counts and transaction flags. · check: `apps/platform-api/src/modules/log-knowledge/__tests__/search-analyze.test.ts:115-133`

## Draft evidence intake

- Import header alias parity: [LOG-13](../../../../../menus/log-dev/AGENTS.md#invariants).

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

- Shared comment secret guard: [LLC-15](../log-lifecycle/AGENTS.md#invariants).

- Changes to activity ordering, cursor binding or entry shapes follow the [Item activity API](../../../../../docs/architecture/platform-api/api/log-knowledge.md#item-activity-3808).

## Search index

- Derived and rebuildable: `search_document` (one row per Item per generation), `search_outbox` (payload-free «rebuild Item X»), `search_index_pointer`, `search_backfill_progress`. No ACL, excerpt or 지식 근거 ("knowledge evidence") text in any of them; visibility stays a query-time rule (ADR-0124).
- Writers enqueue in the same transaction at the single write functions: `item-write.ts` (`insertItem`, `appendRevision`, `setPublicationState`), `access-write.ts`, `concept.ts` (`reviewMapping`), `catalog-write.ts` (`updateRow`, `setRowActive`); all go through `repositories/search-outbox.ts`.
  - A new write that changes published state, the latest Revision, an owner, a concept mapping or an access rule calls it too.
- The consumer (`repositories/search-index.ts`, jobs in `search-index-jobs.ts`) is a service path: it takes no actor, never reads or writes an access rule, and builds a document only from the source's current values under a per-Item advisory lock.
- Post-bulk statistics refresh (#3441): after a bulk write commits (catalog import apply, a completed backfill drain, a generation switch, or a retired-generation purge — never per single-Item edit), callers invoke `knowledge.analyze_search_tables()` once (`SECURITY DEFINER`, migration 0153, `EXECUTE` for `platform_app` only) outside the write transaction. The refresh has bounded lock and statement waits. See [search operations §5.3](../../../../../docs/design/features/log-knowledge-search/README.md#53-재색인롤백searchport-교체).

## Search read

- `SearchPort` (`repositories/search-port.ts`) is candidate generation only and knows nothing about access: the caller hands it an opaque `guard` (the single `visibleItemSql` predicate) that the adapter applies to the Item id inside the statement that produces candidates, counts and suggestions. A new adapter must pass `__tests__/search-port-contract.ts`.
  - Never add an unfiltered count, autocomplete or candidate path.
- `repositories/search-read.ts` is the pipeline (interpret → port → live display → related count); display values come from the latest Revision and the Item row at read time, never from the index.
  - Query interpretation is `domain/search-query.ts` (pure): direction only from the explicit relation or a closed operator between two Event tokens. Concept expansion reads confirmed `equivalent` mappings of models the viewer may see only.
- No exact total anywhere in the answer; the query text is never logged or audited. Contract: `docs/architecture/platform-api/api/log-knowledge.md` «Knowledge search».
