# Intent table

Hand-written. Public names are checked against `tooling/sdk/api/*.api.txt` on every PR. It covers common needs, not the whole SDK.

| Need | Public pieces | Contract | Note |
| --- | --- | --- | --- |
| 표, 목록, 그리드, 표 검색, table, grid | `@ap/components#PlatformDataTable`, `@ap/components#TableQuickSearch`, `@ap/components#useTableUrlState` | [§15](../../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract) | Sort, paging, selection and states are the platform's. The menu declares columns |
| 작은 완전 제공 읽기 전용 표, 요약, 미리보기, 차이, 대화상자 목록, static table | `@ap/ui#Table`, `@ap/ui#TableCaption`, `@ap/ui#TableHeader`, `@ap/ui#TableBody`, `@ap/ui#TableRow`, `@ap/ui#TableHead`, `@ap/ui#TableCell` | [§15](../../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract) | Static Table is for small, fully given, read-only tables (summaries, previews, diffs, dialog lists) with no paging, filtering, export, column controls or selection; anything needing one of those, or whose row count is not bounded by the screen, uses PlatformDataTable (rows mode for given data). |
| 차트, 시계열, 비교 차트, 차트 틀, chart | `@ap/components#AnalysisChart`, `@ap/components#AnalysisChartFrame` | [§16](../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) | Do not draw a chart directly with the engine |
| 가로 막대 끝 글, 범주별 행 라벨, 건수와 비율, bar-end label | `@ap/components#AnalysisChartFrame`, `@ap/components#AnalysisChartHorizontalOptions` | [§16](../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) | Set `horizontal.rowLabels` with a column name and a function of the category key. The bar-end text is also in the tooltip, accessible table and CSV. |
| 범례 트리, 계층 표시 선택, legend tree | `@ap/components#LegendTree` | [§16](../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) | |
| KPI, 지표 카드, stat | `@ap/components#StatCard` | [§13](../../../docs/contract/components/13-01-page-condition-layer.md#13-shared-component-layers) | One metric per tile |
| 페이지 틀, 페이지 머리 | `@ap/components#PlatformPage` | [§8](../../../docs/contract/layout/08-00-shell-slots.md#8-shell-slots) | |
| 분석 화면 배치 | `@ap/components#AnalysisLayout` | [§12.2](../../../docs/contract/layout/12-02-analysis-workspace.md#122-analysis-workspace) | |
| 관리 화면 배치 | `@ap/components#ManagementLayout` | [§12.3](../../../docs/contract/layout/12-03-management.md#123-management) | |
| 패널 여러 개, 분할, 도킹, 패널 재배치, split | `@ap/components#PanelWorkspace` | [§12.8](../../../docs/contract/layout/12-08-panelworkspace.md#128-panelworkspace-decided-adr-0067-결정-391822) | For dense analysis menus with several panels |
| 작업 영역 선언, 패널 역할과 배치 트리, 조건부 패널, 모드별 배치, workspace declaration | `@ap/components#workspace`, `@ap/components#tabs`, `@ap/components#split`, `@ap/components#column`, `@ap/components#preset`, `@ap/components#named`, `@ap/components#conditional` | [§12.8](../../../docs/contract/layout/12-08-declaration.md#128-panelworkspace--작업-영역-선언-api-4493) | Declare a `PanelWorkspace` with this instead of writing its `panels` and `presets` by hand |
| 작업 영역 보기 옵션, 패널 만든 방법 설명, 콜백 없는 옵션 선언, panel explanation | `@ap/components#DeclaredWorkspace`, `@ap/components#declaredWorkspace` | [§12.8](../../../docs/contract/layout/12-08-declaration.md#옵션과-설명-선언-declaredworkspace) | Declare `options` and `explain`; the workspace keeps their state |
| 패널 추가, 사용자가 만드는 차트, 쌓기 설정, 패널 고정과 저장, add panel, made chart | `@ap/components#DeclaredWorkspace`, `@ap/components#declaredWorkspace`, `@ap/components#panelSlots`, `@ap/components#MadeChartFrame` | [§12.8](../../../docs/contract/layout/12-08-declaration.md#패널-추가와-만든-차트-선언-declaredworkspace) | Declare `panels` with `bodies`, `add` and `charts`; the menu only reads data and draws. Inside `DrillLayout`, set its `fill` |
| 드릴다운, 단계별로 내려가기 | `@ap/components#DrillLayout`, `@ap/kernel#useDrill` | [§12.7](../../../docs/contract/layout/12-07-drilldown-layout.md#127-드릴다운-레이아웃-decided-adr-0025) | The menu declares the steps. Set `fill` when the body is a workspace |
| 페이지 조건, 페이지 필터, 조건 입력, 적용된 필터, filter | `@ap/components#PageFilterBar`, `@ap/ui#ActiveFilterBar` | [Platform Component](../../../docs/contract/components/13-10-01-fileattachbutton.md#platform-component) | The page owns draft values and apply |
| 상세 패널, 서랍, drawer | `@ap/components#DetailDrawer` | [DetailDrawer](../../../docs/contract/components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013) | URL-controlled, rendered in the shell slot |
| 변경 이력, 감사, audit | `@ap/components#AuditTimeline`, `@ap/kernel#useEntityAudit` | [§13](../../../docs/contract/components/13-01-page-condition-layer.md#13-shared-component-layers) | |
| 데이터 신뢰, 최신성, 출처 | `@ap/components#DataTrustIndicator` | [§18](../../../docs/contract/components/18-data-trust.md#18-data-trust-contract) | |
| 로딩, 빈 상태, 오류 | `@ap/components#QueryView`, `@ap/ui#EmptyState` | [§19](../../../docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy) | `QueryView` wraps a query result |
| 서버 조회, fetch, 엔드포인트 선언 | `@ap/kernel#useMenuQuery`, `@ap/contracts#defineEndpoint` | [§5](../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) | Declare permission, Context and params in `src/endpoints.ts` |
| 서버 쓰기, 저장 동작 | `@ap/kernel#useMenuAction`, `@ap/contracts#defineAction` | [§5](../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) | |
| 전역 Context 읽기, 기간·사업장, 패널 입력 | `@ap/kernel#useQueryContext`, `@ap/contracts#projectContext` | [§6](../../../docs/contract/kernel/06-00-context-capability-contract.md#6-context-capability-contract) | No panel Context API exists |
| 세션, 권한에 따른 표시 | `@ap/kernel#usePlatform` | [§17](../../../docs/contract/kernel/17-permission-aware-ux.md#17-permission-aware-ux-contract) | Display only. The server decides |
| 다른 메뉴로 이동, 링크 | `@ap/kernel#PlatformLink` | [§22](../../../docs/contract/cross-menu-links.md#22-cross-menu-context-link) | Never build a URL by hand |
| 저장된 뷰 | `@ap/components#ViewSelector`, `@ap/kernel#useSavedViewSupport` | [§21](../../../docs/contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract) | |
| 사용자가 저장된 뷰를 연 때 알기, saved view opened | `@ap/kernel#useSavedViewOpened` | [§21.1](../../../docs/contract/kernel/21-01-save-unit.md) | It hears only; it saves nothing |
| 상태 배지 | `@ap/ui#StatusBadge` | [Status & Badges](../../../DESIGN.md#status--badges) | Do not invent per-screen colors |
| 버튼, 입력, 선택, 대화상자, 탭 | `@ap/ui#Button`, `@ap/ui#Input`, `@ap/ui#Select`, `@ap/ui#Dialog`, `@ap/ui#Tabs` | [UI Primitive](../../../docs/contract/components/13-08-ui-primitive.md#ui-primitive) | |
