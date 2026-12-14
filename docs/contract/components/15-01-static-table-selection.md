## 15. Platform Data Table Contract

선언형 페이지 조건 레이어는 §13의 페이지 키 편집기다(Candidate). 표 열 필터·패널 필터와 별개이며 그 상태를 지우지 않는다. 기존 `PageFilterBar` 소비자를 자동 이관하지 않는다.

Table은 플랫폼 핵심 UI다.

- `showRowActionOverflowCue`를 켜면 오른쪽에 가려진 열이 있는 동안 고정된 행 동작 열의 페이드에 화살표를 표시한다. 끝까지 스크롤하면 화살표가 사라진다.

### Static Table selection

표의 `ColumnFilter[]`·FilterLine은 아래 표 필터 계약을 따른다. 페이지 선언 범주를 편집하는 `PageConditionCategories`(§13)는 이 모델이나 표 툴바를 대체하지 않는다.

Static `Table` is for small, fully given, read-only tables (summaries, previews, diffs, dialog lists) with no paging, filtering, export, column controls or selection; anything needing one of those, or whose row count is not bounded by the screen, uses `PlatformDataTable` (`rows` mode for given data).

The static header uses the same tokens as `PlatformDataTable`: `t-table-header`, `bg-surface-sunken`, `text-text-secondary`, `h-8` / `px-4`. Headers preserve the declared letter case. The piece carries no copy; captions, labels and sort handlers belong to the consumer. Numeric headers and cells use `align="end"`. Optional `density="compact"` matches PlatformDataTable table size 작게 (28px rows, 12px font); 12px side padding instead of 16px lets six-column summaries fit a side panel. There is no third size. `TableRow current` marks the row the screen is on (accent surface and `aria-current`); the row's own text shape and weight stay with the consumer. Borders belong to header/body cells, with separate border layout, so a sticky header keeps its bottom line; final body-row cell bottom borders are omitted.

For a fully supplied static table that reorders by live values, `useRowOrderMotion(keys)` returns the ref for the `TableBody`. Pass one stable key per rendered row in DOM order. Existing rows move to their new positions while labels and cell values update immediately. Reduced motion skips the movement.
