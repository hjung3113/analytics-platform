# Platform App — 조립 앱

**mock 조립 기준 설명.** 실제 파서 데이터·SSO·권한 서버·mart가 없다. `@ap/mock-server`(`packages/host/mock-server`)이 서버 역할(Scope/room 재검증, `outcome`+`assessments[]` 응답 envelope)을 흉내낸다. Kernel은 mock을 직접 import하지 않고 `@ap/contracts`의 `PlatformAdapter`를 통해서만 서버에 닿는다(dev·mock 빌드에서는 `src/dev/mock-assembly.tsx`의 `createMockAdapter` 결과를 `main.tsx`가 `#platform-assembly`로 받아 주입, ADR-0009).

기존 4개 Kernel 유닛 프로토타입(`kernel-app-shell`, `kernel-chart-frame`, `kernel-platform-table`, `kernel-context-url-scope`)을 하나의 앱으로 통합해, 플랫폼 다섯 갈래가 실제 메뉴 화면(Consumer) 아래에서 함께 동작하는지 검증한다. 그 프로토타입은 #1787에서 지웠고 git 이력에 남아 있다.

패키지 구조는 [플랫폼 모노레포 패키지 경계](../../docs/integration/platform-packages.md)를 따른다.

저장소 루트에서 실행한다(Node 26.7.0, pnpm 11.1.1):

```sh
pnpm install
pnpm dev           # http://127.0.0.1:5173
pnpm typecheck
pnpm test
pnpm build         # mock 데모 산출물(--mode mock)
pnpm --filter @ap/platform-web build:prod        # 운영 빌드 — AP_PLATFORM_ASSEMBLY(실어댑터 조립, #154) 필요
pnpm --filter @ap/platform-web check:prod-graph  # 운영 모듈 그래프에 mock·DevTools 없음 확인(#153)
```

## 다섯 갈래 ↔ 코드

| 갈래 (AGENTS.md) | 위치 |
| --- | --- |
| Kernel: Menu Registry, 전역 Context, URL 계약, 권한·Scope, 즐겨찾기/최근/활용 계측 | `packages/sdk/kernel`(`@ap/kernel`: `createRegistry`, `PlatformProvider`, `usePlatformQuery`, i18n), 메뉴 선언은 `menus/<space>/<group>/src/index.ts` 또는 `platform/<feature>/src/index.ts`(앱 `src/menus.ts`가 연결), URL codec·manifest·응답 envelope 타입은 `packages/sdk/contracts` |
| 공통 컴포넌트 | `packages/sdk/components`(`@ap/components`) — `PlatformPage`(§8 Slot: Context Bar는 `slots.contextBar`로 주입), `PlatformDataTable`, `DetailDrawer`, `AuditTimeline`, `DataTrustIndicator`, `StateView`(§19), `StatCard`. UI primitive·`StatusBadge`·토큰은 `packages/sdk/ui`(`@ap/ui`) |
| 차트 계약 | `packages/sdk/components/src/chart/AnalysisChartFrame.tsx` (Zoom/Brush/Reset/Compare/Annotate/Export/More, 4층 상태 분리), `chart/EChart.tsx` |
| 레이아웃 | `packages/sdk/shell`(`@ap/shell`: AppShell 레일 52px·사이드바 240px(접으면 레일만)·페이지 머리 50px, AppRail, AppSidebar 평면 그룹, GlobalContextBar, CommandPalette, RouteOutlet) + 페이지 archetype |
| 메뉴간 연결 | `usePlatform().linkTo()` Context Link helper, `returnTo` 복귀 |

## 페이지 작성 가이드 (Consumer 규칙)

페이지는 `menus/<space>/<group>/src/pages/*.tsx`(플랫폼 기능은 `platform/<feature>/src/pages/*.tsx`)에 default export로 두고 그룹 패키지 `src/index.ts`의 `component`로 lazy 등록되며, 앱 `src/menus.ts`는 `@ap/menu-*` 패키지의 `manifests`를 이어 붙인다. **페이지는 `packages/*`(kernel/shell/components/ui/contracts/mock-server)를 수정하지 않는다.** 공통 컴포넌트가 부족하면 수정하지 말고 필요 사항을 보고한다. 새 그룹 패키지는 `pnpm gen:menu`로 만든다 — 생성기가 쓰는 페이지는 이 스켈레톤(`PlatformPage`, `useMenuQuery`, `QueryView`)이지 도메인 화면이 아니다. 자세한 것은 [`tooling/gen-menu/AGENTS.md`](../../tooling/gen-menu/AGENTS.md).

1. 최상위는 반드시 `<PlatformPage>`. 슬롯: `title`, `description`, `primaryAction`, `secondaryActions`, `contextNotes`(`contextExtension` 위의 안내 배열, fill 페이지에서 접힘), `contextExtension`(page-owned 필터), `dataTrustSummary`, `crumbs`, `children`. 전역 Context Bar·Scope 게이트·Breadcrumb·즐겨찾기는 PlatformPage가 자동 렌더링한다 — 페이지가 날짜 선택기·Scope 선택기를 따로 만들지 않는다(§5 금지).
2. 메뉴가 소유한 데이터 조회는 자기 메뉴 `src/endpoints.ts`에 `defineEndpoint`로 선언하고(권한·적용 Context·assessment kind·한도), 화면은 `useMenuQuery(endpoint, params)` → `<QueryView query={q}>{data => ...}</QueryView>`로 읽는다. 계산·데이터는 `src/mock/`(서버 쪽)에 두고 `pnpm gen:menu`가 앱 mock 조립 `src/dev/mock-assembly.tsx`의 `MOCK_ENDPOINTS`에 `@ap/menu-<group>/mock`으로 등록한다(손으로 `main.tsx`에 넣지 않는다 — lint가 막는다). 다른 메뉴 폴더를 import하지 않고 이동은 `linkTo`만. 로딩/갱신/empty/forbidden/too_large/timeout/error 분기는 QueryView가 한다. 위젯마다 따로 조회하면 부분 실패가 그 위젯에만 머문다(§19). 결정은 [ADR-0019](../../docs/adr/0019-menu-query-endpoint-declaration.md). 예외 두 가지: Kernel 책임 저장소를 읽는 운영 콘솔 화면(권한 `accessDirectory`·감사 `auditTrail`/`entityAudit`·활용률 `usageSummary`)은 `PlatformAdapter` 포트 메서드를 `usePlatformQuery`·표 `loadPage`로 직접 부르고, 클라이언트가 이미 가진 것의 투영(Registry 카탈로그)은 요청 없이 그린다 — 기준은 [패키지 경계](../../docs/integration/platform-packages.md) §4. 새 메뉴 데이터를 위해 포트 메서드를 늘리지 않는다.
   - 요청 모양·권한·Scope·한도 판정은 서버가 엔드포인트 선언 사본으로 한다 — 규칙은 [체크리스트 §3](../../docs/integration/real-server-checklist.md). 페이지가 권한 판단을 하지 않는다.
   - 0건을 수집 중단/지연으로 해석하지 않는다. `null` 값은 0이 아니라 “미확인”이다.
3. 전역 Context 읽기: `const { global } = usePlatform()` (`from`,`to`,`roomNames`,`condition`,`selection`,`lotIds`,`ppid`,`recipeIds`,`metricId`,`metricVersion`, `scopeId`). 전역 변경은 사용자의 명시적 액션일 때만 `setGlobal(patch)`.
4. Page-owned URL 상태: registry의 `pageKeys`에 등록된 키만 `pageParam(key)` / `setPage({key: value|null}, {replace?})`. 미등록 키를 쓰지 않는다. 탭·필터·정렬처럼 공유 링크로 재현돼야 하는 것만 URL에 둔다.
5. 다른 메뉴로 이동은 반드시 `linkTo(menuId, { params, page, global, returnTo: true })` + `<PlatformLink href>` 또는 `navigate()`. URL 문자열을 직접 조립하지 않는다(§22). 목적지 객체 ID(`params`)와 분석 Context(`global`)는 분리한다 — 상세로 갈 때 Selection을 목적지 ID로 바꾸지 않는다. 상세의 “분석으로 돌아가기”는 `pageParam('returnTo')`로 받은 URL을 그대로 `navigate()`한다(§6.4).
6. 차트는 `AnalysisChartFrame`으로 감싼다. 시리즈 색은 `packages/sdk/ui/src/styles/platform-tokens.css` 변수명(`chart-series-1`…`chart-series-4`, `chart-blue`, `chart-teal`, `chart-green`, `accent-warn` …). 차트 클릭으로 전역 Context를 조용히 바꾸지 않는다 — 드릴다운은 `onPointClick`의 명시적 이동, 구간 승격은 프레임의 “분석 구간 적용”. 패널 사이에 차트 선택을 잇거나 «다음 분석»을 켜려면 [분석 선택 전달](../../docs/contract/chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)을 따른다.
7. 표는 `PlatformDataTable`: `loadPage`는 `useMenuFetch(pageEndpoint).fetch({ ...filters, ...query }, signal)`(params에 `PageQuery`를 펼치고 서버는 `sortAndPage`로 답한다), 열은 `PlatformColumn<T>`(`id` = 서버 정렬 필드·열 설정 키·URL sort 값, 표시 전용은 `sortable: false`)로 선언한다. 내보내기·복사는 표가 소유한다([components/AGENTS.md](../../packages/sdk/components/AGENTS.md), 06 §15). 상세는 `DetailDrawer` + `Field` + `AuditTimeline`. 정렬·페이지·드로어 탭은 manifest `pageKeys`에 등록하고 `parsePageIndex`·`parseTableSort`·`encodeTableSort`로 다루며 잘못된 값은 대체하지 않고 경고로 보인다(표의 sort/page는 `useTableUrlState`가 경고 문장과 표의 `urlState`를 함께 준다). 행 집합 필터가 바뀌면 같은 `setPage`에서 `page`를 지우고, 전역 Context 변경 때 지울 키는 manifest `contextResetKeys`로 선언한다(페이지가 지우는 effect를 쓰지 않는다, #45).
8. 스타일은 DESIGN.md 토큰 유틸리티만 사용: `bg-surface-card`, `border-border-subtle`, `text-text-muted`, `bg-accent-primary-soft`, `t-page-title`/`t-section-title`/`t-card-title`/`t-stat`/`t-caption`/`t-mono`/`tabular` 등. 임의 hex·그림자 스택·pill 버튼 금지. 상태 색은 `StatusBadge`(success/warning/danger/neutral/info)만.
9. UI 문구는 `const { tx, lang } = useI18n()`로 한/영 모두 제공(`lang === 'ko' ? … : …` 또는 `tx({ko, en})`). 설비 ID·팀명 같은 마스터 값은 번역하지 않는다.
10. 합성 데이터는 서버 쪽(`menus/<space>/<group>/src/mock/`, 플랫폼 기능은 `platform/<feature>/src/mock/`)에 둔다. 화면에는 표시 라벨만 남기고, 화면과 서버가 함께 쓰는 순수 계약(타입·코덱)은 `src/endpoints.ts`에 둔다.

## 확인된 동작 (셸/Kernel)

- 52px 시스템 레일과 평면 그룹 사이드바(240px, 접으면 레일만), `[` 단축키. 메뉴 검색은 레일 팔레트에서만 제공하며 즐겨찾기/최근 방문은 펼친 사이드바에서 표시한다. 페이지 머리 50px와 Context Bar는 함께 sticky로 유지한다.
- 권한 기반 메뉴 노출(역할 전환: 레일 하단 `topBarTools` 슬롯의 개발 도구 `src/dev/DevTools.tsx`, SSO 대역), 직접 URL은 서버 거부 화면.
- Scope 단일 선택 + 서버 재검증(검증 중/검증됨/접근 불가), Scope 전환 시 Site 경계 Context 명시 초기화.
- 기간 `1일/7일/사용자 지정`, 사용자 지정 날짜(양끝 포함)→`[D1T00:00:00,(D2+1)T00:00:00)`, 초 단위 입력.
- room_name / Condition(StGroup·분임조·Maker+Model 중 하나) / Selection(부재·명시·명시적 빈 집합), 조건 밖 선택 경고(자동 제거 없음).
- 미지원 Context는 URL에 보존되고 “이 화면에서 미사용”으로 표시(그 화면이 어느 키도 지원하지 않으면 Context 바를 그리지 않는다, #1944).
- URL 계약 오류(`v=2`, 한쪽 기간, 공집합 표식 충돌 등)는 보정 없이 오류 화면.
- 응답 시나리오 시뮬레이터(플라스크 아이콘, 같은 개발 도구)로 §19 taxonomy 전 상태 재현 + 계약 검증 링크. "응답 형식 오류"는 화면이 렌더 중 예외를 던지게 해 Error Boundary(§4)를 확인한다.
- Registry `primary`(그룹 대표 목적지): 그룹당 정확히 하나를 `createRegistry`가 강제한다.
- 차트 주석은 서버가 소유하고 `(chartId, scopeId)`로 키한다. 화면은 `adapter.listAnnotations`·`saveAnnotation`·`deleteAnnotation`으로만 읽고 쓴다(삭제는 작성자만, 감사 기록 — ADR-0041)([06 §16](../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)). 이 앱의 mock 어댑터는 메모리에 둔다(새로고침 시 소멸).
- 표 내보내기(CSV·XLSX)는 표 부품이 소유한다([06 §15](../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract), [ADR-0008](../../docs/adr/0008-table-owned-export-fixed-toolbar.md)).

## Candidate / Open으로 남긴 것

- 최초 진입 기본 기간 Δ=24h(1일) — 결정 문서상 Open, 여기서는 Candidate.
- 대표 목적지 권한 없음 그룹 카드: 비활성 + 사유 표시(08).

하위 경로 배포는 `AP_BASE_PATH=/analytics-platform/demo/ pnpm --filter @ap/platform-web build`로 지정한다(기본 `/`, 앱이 Vite `BASE_URL`을 위치 어댑터에 주입, [ADR-0030](../../docs/adr/0030-location-adapter-base-path.md)).
