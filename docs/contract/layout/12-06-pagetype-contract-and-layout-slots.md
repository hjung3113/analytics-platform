### 12.6 pageType의 현재 계약과 레이아웃 슬롯 (#104, #156)

**지금 pageType이 강제하는 것:** manifest의 `pageType`(5종 중 하나)과, 생성기(`pnpm gen:menu --page-type`)가 만드는 화면 뼈대의 콘텐츠 슬롯(위 12.1–12.5의 슬롯 이름, 읽는 순서 그대로)이다. Page Header·Global Context는 셸 슬롯(§8)이라 `PlatformPage`·셸이 이미 그리므로 뼈대에 다시 넣지 않는다. Data Trust는 12.1·12.2가 슬롯으로 적으므로 뼈대에 `trust` 슬롯으로 넣는다 — `PlatformPage`는 소비자가 넘긴 `dataTrustSummary`만 그리므로 신뢰 정보를 가진 화면이 그 슬롯을 채워야 한다. 슬롯 이름은 12.1–12.5의 영문 표기 그대로다. Management 공통 레이아웃은 `ManagementLayout`, Analysis 공통 레이아웃은 `AnalysisLayout`으로 제공한다. Management 뼈대는 filter·table 자리표시를 공통 레이아웃 안에, actions·drawer·history를 레이아웃 아래에 렌더한다. Analysis 뼈대는 kpi·chart·breakdown 자리표시를 공통 레이아웃 안에 렌더하며, annotation은 chart 노드 안에서 chart 자리표시 바로 뒤에, trust는 레이아웃 아래에 두어 kpi → chart → annotation → breakdown → trust 읽는 순서를 유지한다. 나머지 archetype 뼈대는 점선 구획으로 렌더한다.

**Archetype별 layout 부품과 검증 소비자:** `pageType` 값과 생성기 뼈대는 다섯 종류 모두에 있다. `@ap/components`의 공통 layout 부품이 있는 것은 Analysis Workspace와 Management뿐이다. 나머지 셋을 고른 메뉴는 공통 layout 없이 화면을 직접 배치한다.

| Archetype | layout 부품 | 검증 소비자 (메뉴 경로 또는 화면) | 상태 |
| --- | --- | --- | --- |
| Overview (12.1) | 없음. 뼈대만 | 공통 layout 없이 화면을 직접 배치한다. 구성 화면: `/home`, `/analytics/productivity`, `/tools/eqv-topview`(`/log/my-queue`는 아직 화면이 없다) | Decided: 승격하지 않음, 이유는 아래 «Overview·Catalog» 문단 ([#1684](https://github.com/hjung3113/analytics-platform/issues/1684)) |
| Analysis Workspace (12.2) | `AnalysisLayout` | `menus/clas/clas`의 `OperationTime`. 다른 analysis 메뉴는 `pageType`만 선언하고 자체 배치를 쓴다 | Decided |
| Management (12.3) | `ManagementLayout` | `EquipmentMaster`, `AccessDirectory`, `AuditTrail`, `ImprovementItems`, `RulesScreen`, `CatalogManagement`, `ItemList`, `ModelExplore` | Decided |
| Catalog (12.4) | 없음. 뼈대만 | 공통 layout 없이 화면을 직접 배치한다. 구성 화면: `/metrics`, `/metrics/:metricId`, `/admin/registry`, `/operations/systems`, `/tools/eqv-studio`, `/log/rules`·`/log/rules/:ruleSetKey/:ruleKey`(`ManagementLayout`을 쓴다. `/log/recent-models`는 아직 화면이 없다) | Decided: 승격하지 않음, 이유는 아래 «Overview·Catalog» 문단 ([#1684](https://github.com/hjung3113/analytics-platform/issues/1684)) |
| Workflow (12.5) | 없음. 뼈대만 | 없음. 선언한 메뉴가 없고, VOC 메뉴도 `management`다 | Deferred: 검증 [#1685](https://github.com/hjung3113/analytics-platform/issues/1685) |

새 메뉴가 뼈대만 있는 Archetype을 고르면 생성기의 점선 구획만 받는다.

**Overview·Catalog — Decided (승격하지 않음, #1684, 2026-11-15):** 구성 화면(Overview 3, Catalog 6)을 비교한 결과 `@ap/components`에 `OverviewLayout`·`CatalogLayout`을 두지 않는다. ① 화면마다 되풀이되는 구조(`PlatformPage` 틀, `Panel` 구역 카드, `DetailDrawer` 상세, `QueryView` 영역별 실패, 잘못된 페이지 키 경고)는 이미 SDK 부품이고, 남는 것은 `space-y-3`/`space-y-4` 세로 간격 한 겹뿐이다. ② Catalog는 서로 다른 두 모양이다: 목록 + 상세 서랍(`/admin/registry`, `/operations/systems`, `/metrics`, `/log/rules`)과 객체 한 쪽 + 구역 6개(`/metrics/:metricId`만 §12.4 골격 전부를 채운다). `/tools/eqv-studio`는 편집기다. ③ Overview도 서로 다른 세 모양이다: 런처(`/home`), KPI·추이·분해·Attention List(`/analytics/productivity`), 뷰어 + 상태 목록(`/tools/eqv-topview`). KPI 띠·Attention List·Version/Ownership/Coverage/Usage 구역은 각각 한 화면에만 있고, Data Trust 위치도 머리 슬롯·본문·없음으로 갈린다. §24의 승격 기준(실제 소비자 2–3개가 같은 패턴을 확인)을 채우지 못하므로 지금 슬롯을 정하면 한 화면의 모양을 SDK 계약으로 굳히는 것이다. 12.1·12.4의 슬롯 이름은 생성기 뼈대와 읽는 순서의 안내로 남는다. **다시 여는 조건:** 같은 구조를 가진 두 번째 소비자가 생길 때(예: 구역 6개짜리 객체 쪽을 쓰는 두 번째 Catalog 메뉴, KPI·Attention List 순서를 따르는 두 번째 Overview 메뉴). 그때는 새 시각 부품이므로 UI 규칙 A에 따라 `?variant=` 시안과 소유자 확인을 먼저 받는다.

**Management — Decided ([ADR-0022](../../adr/0022-management-filter-rail-analysis-two-column.md), 구조는 [ADR-0105](../../adr/0105-one-table-filter-model.md)로 바뀜, 소유자 결정 2026-11-01):** `ManagementLayout`은 `table`(ReactNode)/`drawer` 슬롯을 제공한다. 필터 레일은 없다(`filter` 슬롯·접힘 기억·좁은 폭 팝오버 없음). 구조는 표 툴바 한 줄(제목·ⓘ·빠른 검색·컨트롤; 검색은 페이지가 `PlatformDataTable`의 `search` 슬롯에 직접 준다) → 표 위 합친 한 줄(왼쪽 필터 줄의 컬럼 필터 칩, 오른쪽 `N건 · p/P쪽 · 신뢰`; [components.md §15](../components.md)) → 표다. 필터는 열마다 조건 하나이고 편집기의 적용/Enter로 적용된다(칩 ×·지우기는 바로). 조건은 URL의 숨은 `filter` 키 하나가 담는다. 상세는 셸 슬롯(ADR-0013)에 두고 드로어 열림은 URL page key(§6.1)다. 필터 의미·URL key·초기화 키 목록은 화면이 소유한다. 카탈로그는 이 행 없이 같은 표 필터 모델로 합쳐졌고([ADR-0112](../../adr/0112-catalog-joins-table-filter-model-analysis-bar-keeps-apply-once.md)), 분석 막대의 `PageFilterBar`(초안·접이식)만 남았다.

**Analysis — Decided ([ADR-0022](../../adr/0022-management-filter-rail-analysis-two-column.md)):** `AnalysisLayout`은 `kpi`/`chart`/`breakdown` 슬롯을 KPI 띠·차트·분해 표 순서로 16px 간격으로 배치한다. 기본 `density: 'regular'`에서는 자기 폭 960px 이상이고 펼친 차트가 2개 이상이면 차트는 2열이며 홀수 개의 마지막 차트는 전체 폭을 쓴다. 좁거나 펼친 차트가 하나면 1열이다. 같은 행의 차트는 머리·범례 높이를 공유하여 그림 영역 윗변을 맞추고 카드가 행 높이를 채운다. KPI·분해 표는 전체 폭이다. KPI 띠·각 차트·분해 표를 각각 접을 수 있으며 접은 단위는 배치에서 빠지고 맨 위 “접힌 항목” 칩으로 원래 순서에 복원한다. 접으면 칩으로, 펼치면 접기 버튼으로 포커스가 이동한다. 접힌 단위는 계정·메뉴·섹션별 JSON boolean으로 기억한다([브라우저 선호 키](../components/15-01-static-table-selection.md#15-platform-data-table-contract), #2194). 모르는 id는 무시한다. 조회 중단은 보장하지 않으며 펼칠 때 차트·표 로컬 상태는 초기화될 수 있다. 사내에서 분석 메뉴를 새로 만드는 플랫폼 목적에 따라 사용자 결정으로 §24의 반복 기준(소비자 2–3곳)보다 먼저 공통 레이아웃으로 올린다.

**크기·밀도 선택지 (Decided, #547):** 기본 2열(A)은 그대로이며, 차트 섹션의 `span: 'full'`은 열 수와 무관하게 행 전체를 쓰는 hero(B)다. `AnalysisLayout`의 `density: 'compact'`(C)는 자기 폭 640px 미만 1열, 640px 이상 2열, 960px 이상 3열, 1280px 이상 4열이고 마지막 홀수 차트를 늘리지 않는다. 명시한 full 섹션은 compact에서도 전체 열을 쓴다. 읽는 순서를 유지하며 빈 칸을 앞선 항목으로 메우지 않는다. 같은 행은 머리·범례와 본문의 두 행을 공유하고 그림 영역 윗변·최소 폭 보호, KPI·분해 표 전체 폭, 접기·복원 순서·포커스·메뉴별 기억은 모든 밀도에서 유지한다.

`AnalysisChart`·`AnalysisChartFrame`의 `size`는 명시한 값 → 차트 섹션의 명시한 full이면 hero → compact 레이아웃이면 compact → regular 순서로 정한다(KPI·분해 표·독립 차트는 상속하지 않는다). 그림 기본 높이는 hero 360px, compact 200px, regular는 각각 280px·260px다. 명시한 `height`는 그림 높이만 덮어쓰며 상속한 compact 콘텐츠 처리는 유지한다. compact는 ReactNode 설명을 이름 있는 정보 버튼의 hover·키보드 포커스 Tooltip으로 제공하고 지표 버전은 계속 표시한다. 범례 글자는 `text-tiny`로 줄이되 기호·선 패턴·Compare 기간 구분과 동작 이름·보이는 글자는 유지한다. 크기·밀도 변경은 차트 로컬 상태와 포커스를 보존하며 접어서 언마운트하는 기존 의미는 그대로다. 모든 크기에서 §16 상호작용과 §26 접근성 계약을 따른다.

차트의 채움 높이와 바닥값은 [차트 계약 §16](../chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)을 따른다.

승격 판단은 §24(실제 소비자 2–3곳 반복)를 따르고, 패턴별 소비자 현황은 이슈 #104·#156에서 추적한다.

