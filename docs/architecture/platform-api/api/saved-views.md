# Saved Views

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This file is the normative contract for the sections below.

## Saved Views

```text
GET /saved-views
POST /saved-views
GET /saved-views/:id
PATCH /saved-views/:id
DELETE /saved-views/:id
```

`GET /saved-views` accepts an optional `surface` query with one of `voc`,
`tasks`, `task_requests`, or `findings`. Create requires `surface`, `name`, and
`filter`; update accepts `name` and/or `filter`. Create and update return
`409 conflict.saved_view_name_taken` when the actor already has a saved view
with that `surface` + `name`.

On create and update, the `filter` object is parsed against the list-query
schema for its selected surface: VOC, Tasks, Task Requests, or Findings. The
mapping lives in `apps/platform-api/src/modules/saved-views/service.ts`. The VOC
filter may carry `q` (the inbox search term) alongside the other list keys.
Create and update reject `tab=all` and `tab=mine` outside `view=inbox` with
`422 validation.failed`. The sidebar rejects a historical filter with that
combination on apply, before navigating or requesting the VOC list.

For Tasks, Task Requests and Findings the persistence boundary uses the strict
list-filter schemas with `cursor` and `limit` omitted. Create and update reject
those paging keys, and a stored historical payload containing either fails
closed with the same `422 validation.failed` as any invalid stored filter.
The original validated wire input remains the persisted value.

A list is ordered by name. One stored row that fails the read schema fails the
whole list of its surface with 422; the row can still be deleted by id.

`PATCH` checks the filter the row will hold with the create rules. A rename alone
re-checks the stored filter, so it is refused with 422 on a historical row that no
longer passes them. A request with a replacement filter checks only that one: it
repairs the row under the same id.

### What applying a stored VOC filter opens

The sidebar opens `inbox` or `triage`, and `my` as the personal VOC list (menu
`voc`) when the app has that menu; a filter without a view opens `inbox`. An empty
string counts as an absent key, and `managed_system_id: all` opens no system on
`inbox` and `triage`.

| View | Mapped keys it applies | Another mapped key with a value |
| --- | --- | --- |
| `inbox` | Search, sort, tab, system, severity, reporter status, owner, analytics area | None exists |
| `triage` | Tab, system, analytics area | Opens nothing |
| `my` | None | Opens nothing |

`triage` and `my` refuse the tabs `all` and `mine`.

Saving `inbox` or `triage` stores the same keys. The selected VOC (`focus` in the
address) is not stored: a view is a list filter, not one opened VOC.

An analytics area is an area id or `unset` (VOCs without an area). An inbox view stored
with an area and no tab opens without a tab: the inbox then asks for no tab, not for its
default `untriaged`, and keeps the other stored conditions (`useInboxState.ts`).

Keys outside the sidebar's key table are kept in the row and dropped on apply:

- The VOC list API uses `filter.trace_id`, `pin_voc_id` (`triage` only) and the paging
  keys (`listVocsQuerySchema`, `modules/voc/read/list.ts`). The opened list is read without the
  stored values and pages from the start.
- The API ignores an unknown key, so dropping it changes nothing.

### Differences from the Core store

The Core store is `platform.saved_views` ([ADR-0099](../../../adr/0099-server-saved-view-persistence.md)). A
later move of these rows has to settle each line. The behaviour of both stores is
pinned by `saved-views-routes.integration.test.ts` and
`platform-saved-views.integration.test.ts`. Read from the code or the schema, without a
test: that Core has no name length limit at all (121 characters are tested), its id order
for equal times, that `/saved-views` checks no version, how a menu treats a stale Core row
on apply, and the precision of the times.

| Topic | `/saved-views` | Core, private menu view |
| --- | --- | --- |
| Belongs to | Person, workspace, surface | Person, workspace, menu |
| Same name twice | Refused per person and surface (409) | Allowed |
| Name | Trimmed, 1 to 120 characters | Trimmed, not blank, no length limit of its own |
| Order | Name | Last change first, then id |
| Filter | Exact JSON object, checked by the surface's list schema on write and read | Page pairs, not checked against the menu |
| Row that no longer passes | Fails the list; deletable or repaired with a new filter by id | Listed; the menu decides on apply |
| Change | Last write wins | `expectedVersion`; a stale one is a conflict |
| Deletion | Row is removed | Row moves to a tombstone and can be restored |
| Another person's row | 404 | Denied for a private view |
| Another workspace's row | 404 | Absent |
| Times | `created_at`, `updated_at` with microseconds | `created_at` with microseconds, `updated_at_ms` in milliseconds |

### Comparing the stored rows with the Core store

`node dist/cli/saved-views-compare.js` (local: `pnpm --filter @ap/platform-api saved-views:compare`)
converts every row in one read-only transaction, converts it back and compares.
It changes nothing and prints counts per workspace, never an id, name, filter
value or person; `workspace` is only the position in the output.

- `rows`: per surface. `convertible`: rows Core can hold as a private menu view.
- `notApplicable`: rows a move has to keep exactly, by reason: `filter-invalid`, `surface-without-screen`, `tab-not-in-view`, `key-not-mapped`, `key-not-in-menu`, `value-cleared` (an empty value or `all` systems, which the sidebar leaves out of the address), `name-changes` (Core would store the name trimmed), `core-refused`.
- `roundTripDiffers`: rows that do not come back equal. It must be 0.
- `nameCollisions`: convertible rows whose owner already has a Core view of that menu and name. Core allows this; the person sees two equal names.
- `updatedAtRounded`: rows whose `updated_at` is finer than Core's milliseconds. For `updated_at` the comparison works in milliseconds, as the API does; `created_at` is compared exactly.

Exit codes: 0 when `roundTripDiffers` is 0 everywhere, also with no rows; 1 on a
difference or a failure (only the error name is printed); 2 on wrong usage.
The converter is `apps/platform-api/src/modules/saved-views/core-view-converter.ts`;
the key tables it shares with the sidebar are in
`packages/feature/shared/src/vocs/saved-view-keys.ts`.
