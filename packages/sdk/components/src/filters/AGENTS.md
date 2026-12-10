# @ap/components `src/filters/` — page conditions and column filters

Package-wide rules: [components/AGENTS.md](../../AGENTS.md), which also holds the `OutcomeScope` rules CMP-04 and CMP-05. This guide holds what is specific to `filters/`; the table that wires the column filters is [table/AGENTS.md](../table/AGENTS.md).

- `PlatformDataTable.tsx` only wires column filters; their declarations and validators live here.
- Keep declarations and validators memoized on their inputs. Contract: [Components §15](../../../../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract).
- Faceted set dialog (`FacetedSetDialog.tsx`): remount with a caller session key when replacing an open session.
