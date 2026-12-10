## 9. Information Architecture

**층 계약 (Decided):** 내비게이션은 업무 시스템(공간, §9.1) → 그룹 → 메뉴의 세 층이다. 계약이 고정하는 것은 이 층 구조뿐이고, 그룹 목록·순서·공간 귀속은 앱 조립이 `GROUPS`(`apps/platform-web/src/menus.ts`)로 선언한다([ADR-0026](../../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md), [ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)).

초기 IA 기록(공간 층 도입 전의 최상위 Navigation Group, 지금의 그룹 목록이 아니다):

```text
Overview

Equipment
Master Data
Analytics
Metrics
Notice & VOC
Administration
```

표시명은 운영 개요 / 설비관리 / 기준정보관리 / 생산성 분석 / 지표관리 / 공지·VOC / 관리·감사였다. 공간 층이 생긴 뒤 그룹은 공간마다 나뉘어 늘었고(관리·감사는 운영 콘솔로 이동), 지금 목록은 `GROUPS`가 원본이다. `../product/domain-menus.md`의 6개 도메인 중 공지와 VOC가 한 그룹을 공유하고, 운영 개요·관리·감사는 플랫폼 기능이다. 도메인 개수와 내비게이션 그룹 개수를 같게 맞출 필요는 없다. 하위 화면 배치와 표시명 변경은 별도 설계 결정이다.

Sidebar 기능(셸 구조는 §7, ADR-0011):

- Collapse / Expand(240px ↔ 레일만, `[` 단축키·레일 섹션 버튼, #2727)
- 그룹은 기본적으로 섹션 제목, 메뉴는 그 아래 목록. `hideLabelWhenSingle` 그룹은 보이는 메뉴가 하나일 때 확장된 사이드바에서 제목을 생략한다(06 §5, Candidate)
- Favorite
- Recent (사이드바와 플랫폼 홈 모두 지금 전역 Context를 따르고 그 메뉴 자신의 저장된 page 상태만 되살림, §6.4·#3504·#3507). 사이드바 링크의 접근성 이름에 “최근 방문” 맥락을 포함한다.
- Permission-aware visibility
- 메뉴 검색은 레일의 Command Palette(§10)로 한다. 사이드바 안에 별도 메뉴 필터를 두지 않는다.

메뉴가 늘어날수록 평면적인 Sidebar 확장은 금지한다.

<a id="91-워크스페이스-decided-2026-09-26"></a>
### 9.1 업무 시스템 (Decided, 2026-09-26)

메뉴가 많은 여러 업무 시스템이 한 사이드바에 평면으로 쌓이지 않도록, 그룹 위에 **업무 시스템** 층을 둔다. 업무 시스템은 **독립된 업무 단위**다(**업무 시스템 구성 개정 Decided, 2026-10-08, [ADR-0026](../../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md)**). 모든 업무 시스템은 같은 App Shell·Kernel·전역 Context·권한 계약을 공유하며, 업무 시스템은 사이드바에 표시할 그룹 집합과 진입 권한만 나눈다. 화면 설계 상세는 [15 멀티 워크스페이스](../../design/multi-workspace-ui.md)다.

| 업무 시스템 | 대상 | 그룹 / 화면 |
| --- | --- | --- |
| MARS (생산성 분석) | 분석 엔지니어 | 개요·분석 대시보드, Cycle Time·Wafer/Job·드릴다운과 관련 상세 |
| BRAVO (지표관리) | 지표 관리자 | 지표 카탈로그·정의/버전·발행/이력·사용처 |
| CLAS (생산성 분석) | 분석 엔지니어 | 메뉴가 MARS와 다른 별도 생산성 분석 시스템. 이 플랫폼에는 견본 메뉴 설비 동작시간(TopN 가로 막대·LaneTimeline 소비자, #590)이 있고 기존 CLAS 화면 이전은 계획이다. 권한은 `analytics:view`를 쓴다 |
| 표준 로그 개발 | 로그 개발 담당자 | 모델별 개발 현황·단계, 검증 Round·규칙/결함·협력사 검토(도메인 구현은 별도 제품이 소유) |
| 업무 흐름 | 기능 담당자 | 대시보드·VOC 처리·Finding·Task 관리·설문 운영·연동·설정(시스템·Analytics Area·흐름 정책), 메뉴별 F 판정(설정은 F∧C), [ADR-0110](../../adr/0110-platform-feature-roles-and-scope.md) |
| 운영 콘솔 | 플랫폼 관리자 | 플랫폼 관리·권한(요청 검토·부여 목록)·시스템 연결 상태, 메뉴별 C 판정, [ADR-0110](../../adr/0110-platform-feature-roles-and-scope.md) |

- **시스템 이름과 부제(Decided, 2026-10-20, #472):** 업무 시스템 `label`은 시스템 이름(MARS·BRAVO·운영 콘솔)이고 선택적 `subtitle`(`SpaceDef`·`PlannedSpace`, 있으면 ko·en 모두 비어 있지 않아야 하며 Registry가 거부한다)은 그 성격을 한 줄로 설명한다(MARS는 `설비 생산성`, CLAS는 `설비 동작시간`, BRAVO는 `지표관리`, 운영 콘솔은 없음). 업무 시스템 id·경로·권한은 이름과 무관하다. 시스템을 설명하는 목록 — 플랫폼 홈 런처와 전환기의 실제·준비 중 행 — 만 부제를 보인다. 홈은 시스템 이름 옆에 부제를 표시하고 같은 행에 `description`을 유지한다(#2539). 짧은 자리 — 레일, 전환기 버튼 이름·툴팁, 사이드바 머리 시스템 이름, 팔레트 시스템 경로, breadcrumb, 기능 머리, 즐겨찾기·최근 소속, 경로 거부 문구, 관리 화면의 업무 시스템 이름 — 는 이름만 쓴다. 메뉴 그룹 제목(`GroupDef.label`)은 사이드바 섹션이지 시스템이 아니라 바뀌지 않는다.
- **사이드바 Scope 표시(Decided, 2026-11-02, #1251, [ADR-0108](../../adr/0108-space-scope-presentation-field.md)):** 선택 `SpaceDef.scopePresentation?: 'default' | 'hidden'`(없으면 `'default'` = 오늘의 동작: 공간의 `scopeControl` 컴포넌트(사이드바), 없으면 제목 줄의 분석 `ScopeSelector` 칩(#2727)). `'hidden'`은 `ScopeSelector` 대체만 없앤다 — 앱 `scopeControl.For`가 돌려준 컴포넌트는 그 공간의 명시적 표면이라 그대로 그리고, `null`이거나 슬롯이 없으면 사이드바와 제목 줄 모두 아무것도 그리지 않는다(빈 틈 없음). 표시만 바꾸고 ACL·조회는 바꾸지 않는다. Registry는 `'hidden'` 공간에 `requiresScope: true` 메뉴(모듈 메뉴 포함)가 하나라도 있으면 공간과 메뉴 이름을 붙여 `RegistryError`로 거부한다. 엔드포인트와 동작은 자기 `requiresScope`를 가지며 Registry가 보지 못하므로, 숨긴 공간의 메뉴는 Scope가 필요한 엔드포인트·동작을 쓰지 않는다(앱 통합 테스트 `server-conformance.test.ts`가 mock 엔드포인트 목록으로 확인). 메뉴 단위 재정의는 구현하지 않았다(`.planning/backlog.md`).
- **피드백 추적 선언(Decided, 2026-11-03, #1289 노드 h, [ADR-0110](../../adr/0110-platform-feature-roles-and-scope.md) 결정 5):** 선택 `SpaceDef.feedbackTracking?: true`. 있으면 서버가 시작할 때 이 업무 시스템을 피드백 추적 시스템으로 자동 등록한다(앱 빌드 파일을 서버가 읽음). 없으면 자동 등록하지 않는다(손으로는 등록할 수 있다). 선언만 한다 — ACL·조회·화면은 바꾸지 않고 연결이 권한을 주지 않는다(ADR-0068 결정 1). Registry는 `true`가 아닌 값을 `Space "<id>" feedbackTracking must be true when present`로 거부한다.
- **플랫폼 홈:** 접근 가능한 업무 시스템을 고르는 시스템 런처다(카드 → 최근 방문·즐겨찾기 → 공지, [ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)). 모든 메뉴를 중복 나열하지 않는다. 홈 링크는 전환기 머리의 `플랫폼 홈`이다(`registry.platformHome`을 열 수 있을 때만, 15 §3.2·§8). 레일 로고는 링크가 아니다. (ADR-0070: 홈 링크는 전환기 팝오버 `플랫폼 메뉴` 구역과 전역 화면 사이드바의 `홈`이 맡고, 홈 순서는 카드 → `내 할 일` → 즐겨찾기·최근 방문·공지다. 15 §3.2)
- **메뉴 권한과 공간 진입(Decided, #1099a):** 메뉴를 열 수 있는지는 `menuPermissions(menu)` 전체(주 권한 AND 추가 권한, §5)와 공간 진입 권한의 AND다. 전역 유틸리티 메뉴는 공간 진입을 건너뛰고 메뉴 권한 목록만 본다. 운영 콘솔 접근(`console:access`)과 기능 접근(`features:access`)은 서로 독립이며 한쪽이 다른 쪽을 넓히지 않는다. 운영 콘솔 접근 디렉터리의 메뉴 목록은 주 권한을 가진 행을 보이되 빠진 공간·추가 권한을 이유로 표시하며, 서버 판정의 증거가 아니다.
- **전역 유틸리티 메뉴(Decided, 2026-10-09, [ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 플랫폼 홈·공지·내 VOC는 어떤 업무 시스템에도 속하지 않는다. 자기 메뉴 권한(`platform:view`·`notice:view`·`voc:view`)으로만 판정하고 업무 시스템 진입 권한을 거치지 않으며, 접근 가능한 업무 시스템 수에 들지 않는다. 이 화면에서는 업무 시스템 사이드바를 붙이지 않고 레일의 업무 시스템 표식도 끈다. 명령 팔레트에서는 업무 시스템이 아닌 별도 묶음(플랫폼)으로 보인다. Registry 표현: `GroupDef.space: null`(명시 필수). 다른 메뉴를 전역으로 올리려면 이 규칙을 개정한다. **개정(Decided, 2026-10-22, [ADR-0070](../../adr/0070-global-features-platform-menu-and-voc-drawer.md)):** 전역 메뉴에 알림·설문·권한 요청을 더한다(각자 자기 메뉴 권한, 알림·설문·권한 요청은 #594의 뒤 PR이 자기 권한을 정하기 전까지 `platform:view`를 쓴다 — `PERMISSIONS`는 서버 읽기와 함께 추가한다, ADR-0068). 권한 요청은 `platform:view`를 그대로 둔다 — 로그인한 모두가 요청할 수 있고 요청별 판정은 기능 서버가 한다(#657 결정, 2026-10-24). 전역 화면에는 업무 시스템 사이드바 대신 플랫폼 사이드바(`홈` / `내 활동` / `공지`)를 붙인다. 업무 시스템 안에서는 전환기 팝오버의 `플랫폼 메뉴` 구역이 같은 목적지를 연다. `플랫폼`을 업무 시스템으로 만들지 않는다(15 §3.2).
- **업무 흐름·운영 콘솔·직속 메뉴 (Decided, 2026-11-03, 소유자, [ADR-0110](../../adr/0110-platform-feature-roles-and-scope.md), [ADR-0100](../../adr/0100-feature-navigation-and-independent-access.md)의 배치를 개정):** 기능 처리 화면은 `flow`(업무 흐름) 공간에, 플랫폼 관리는 `operations`(운영 콘솔) 공간에 있다. 업무 흐름은 대시보드·VOC 처리·Finding·Task 관리·설문 운영·연동·설정 섹션을 갖고(`homeMenuId`는 대시보드, 정규 경로 `/flow/<메뉴 id>`), 운영 콘솔은 플랫폼 관리·권한·시스템 세 섹션(`/operations/<메뉴 id>`, 시스템은 업무 시스템과 추적 시스템의 연결 상태를 보이는 조회 전용 `console:access` 화면, #1289 node j)을 갖는다. 두 공간 모두 공간 권한을 걸지 않는다. 열 수 있는 멤버 메뉴가 없으면 공간이 보이지 않고, 있으면 `spaceEntry`(마지막 화면 → 열 수 있는 구현 홈 → Registry 순서의 첫 열 수 있는 구현 메뉴)가 맞는 곳으로 보낸다. 섹션별 권한은 업무 흐름 F(설정은 F∧C, `additionalPermissions`), 운영 콘솔 C이고 서버가 요청마다 판정한다. 공간 없는 직속 그룹(공지·FAQ·VOC·설문)은 로그인 전원이 쓰고, 전역 `내 활동`은 알림(레일 종, 사이드바 항목 숨김)·내 Task(F, `/my-tasks`)·권한 요청이며 앱 조립이 순서를 정한다. 승인된 그룹 이름은 `VOC 처리`·`소통`이다(ADR-0110). 슬롯 `scopeControl`·`navCounts`·`spaceNavSection`의 `For`는 `(공간 id, 현재 route 메뉴 | null)`을 받아 소비자가 메뉴 선언으로 고르고, 거부하면 null(섹션 제목도 그리지 않는다)이다. 현재 route 메뉴를 열 수 없으면(`canOpen` 거부) 셸이 `For`를 부르기 전에 세 슬롯을 막아 하위 훅·세션·조회가 마운트되지 않는다(같은 공간의 다른 멤버가 공간을 열어 두어도 같다). 반환 컴포넌트는 모듈 수준 하나이고 거부는 하위 훅이 마운트되기 전에 일어난다. Kernel은 기능 식별자를 알지 않는다.
- **협업 기능 배치:** 현재 운영 콘솔·내 활동 배치는 위 ADR-0110(ADR-0100을 개정)을 따른다. 기능 Consumer와 SDK의 의존 경계는 그대로 유지한다.
- **기존 메뉴 귀속(Decided, 2026-10-09, [ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 운영 개요(플랫폼 현황)는 홈 런처에 합친다. 설비관리·기준정보관리는 생산성 분석 업무 시스템(분석 그룹 다음), 관리·감사는 운영 콘솔, 공지·내 VOC는 전역 유틸리티다. 경로와 메뉴 권한은 바꾸지 않는다. 가공 상태 조회처럼 아직 없는 메뉴는 만들 때 정한다. 사용자용 VOC·설문의 1단계 읽기·원본 화면 쓰기 규칙은 [저장소 연결 문서](../../integration/repository-layout.md#feedbackops-통합-방식-decided-2026-09-26)를 따른다.
- **업무 시스템별 마지막 화면 복원(Decided, 2026-10-09, [ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 레일·홈 카드로 업무 시스템에 들어가면 그 업무 시스템의 마지막 화면으로 간다. 사용자+업무 시스템별로 탭 세션 범위에 저장하고(기기·세션 간 동기화 없음), 가기 전에 경로·메뉴 권한·업무 시스템 진입·등록 page key를 다시 확인한다. 마지막 화면은 되살리되 carry set 키는 되살리지 않는다(§22). 복원할 수 없으면 구현된 업무 시스템 홈을 우선 쓴다. 홈이 예정 또는 진입 불가이면 해당 업무 시스템의 Registry 등록 순서에서 열 수 있는 첫 구현 메뉴로 간다. 구현 목적지가 없으면 열 수 있는 예정 홈 또는 첫 예정 메뉴로 안내한다(#2535). 현재 업무 시스템을 다시 누르면 아무 일도 하지 않는다. 전역 Context는 지금 값을 쓰고 업무 시스템마다 과거 값을 되살리지 않는다. 앱이 업무 시스템 id를 바꿀 때를 위해 `PlatformProvider`가 선택 prop `spaceIdMigrations`(옛 id → 새 id)를 받아 옛 키로 저장된 마지막 주소를 읽을 때 새 id로 옮긴다(새 키가 있으면 새 키 우선, 쓰기는 새 id만; 2026-10-27, 713m D3, [ADR-0090](../../adr/0090-repo-structure-by-branch.md)).

- **노출:** 업무 시스템 전환은 레일 맨 위 업무 시스템 전환기(팝오버 카드, 15 §3.2·ADR-0042, 2026-10-19)로 한다. 카드를 고르면 사이드바와 레일 섹션이 대상 업무 시스템 것으로 바뀌고 포털 재진입을 강제하지 않는다. 카드는 `accessibleSpaces` 중 `spaceEntry`가 있는 것만 레지스트리 순서로 그리고, 보조 문구는 `이어서: <메뉴>`(검증된 마지막 화면) 또는 `시작: <메뉴>`다. 현재 업무 시스템 카드를 다시 고르면 이동 없이 닫고 전환기 버튼으로 포커스를 돌린다. 전환기는 레일 하나에만 둔다 — 사이드바 머리 전환기나 사이드바 탭을 두지 않는다(ADR-0028). 접근 가능한 업무 시스템이 하나여도, 업무 시스템 밖 화면에서도 전환기는 있다(업무 시스템 밖에서는 현재 표식이 없다). 업무 시스템이 하나뿐인 사용자는 카드 하나와 `플랫폼 홈`을 본다. 업무 시스템 안에서는 레일 섹션 버튼(그룹 단위)이 같은 업무 시스템의 다른 섹션으로 보내며 현재 섹션을 누르면 아무 일도 없다. 현재 섹션은 `aria-current="true"`다(`page`는 현재 메뉴만). 업무 시스템 진입 권한도 §17 규칙을 따른다(비노출 + 직접 URL은 서버 검증).
- **Context:** 업무 시스템 전환은 §6.4의 셸 내비게이션과 같은 규칙을 따른다. 등록된 전역 Context(Scope·기간·설비 선택 등)는 전부 보존하고, 대상 화면이 지원·검증한 값만 적용한다. 예: 사용자용 가공 상태 조회에서 본 설비·기간으로 개발자용 트레이스를 바로 연다.
- **Registry:** 소속 업무 시스템은 메뉴가 아니라 **그룹이** 선언한다(`GroupDef.space`, **필드명 Decided, 2026-09-27**). 현재 업무 시스템은 매칭된 라우트의 메뉴에서 유도하며 업무 시스템용 URL 키는 없다(§6.4: 경로가 이미 업무 시스템이다 — 정규 경로는 `/{업무 시스템 id}/…`, ADR-0093). 위 표의 **업무 시스템별 배치**는 Decided다. **업무 시스템별 그룹 수 상한은 두지 않는다(Decided, 2026-09-27)** — 새 그룹은 업무 시스템 추가보다 먼저 기존 그룹에 흡수할 수 있는지 검토하고, 업무 시스템당 7개 이하를 권장한다. 표 항목 중 무엇이 그룹이고 무엇이 그 아래 화면인지는 각 업무 시스템을 구현할 때 정한다.
- **운영 콘솔 권한(Decided, ADR-0100 개정):** 공통 공간 권한은 없고 각 메뉴의 F/C 조건으로 접근을 판정한다. 기능 운영은 F, 플랫폼 관리는 C, 기능 관리는 F와 C 모두 필요하다. 메뉴 활용률 열람은 `console:access`(Admin)만 한다([ADR-0136](../../adr/0136-verification-expected-behavior-and-criteria.md)). 권한/역할 화면(`/admin/roles`, #49)은 **조회 전용**이다 — 사용자별 보유 권한, 그 권한이 여는 메뉴(Registry `permission` 기준 클라이언트 조인이며 권한 증명이 아니다), 사이트별 부여 room_name을 보여 준다. 부여·회수의 원천은 **분리(2026-09-29 Decided, 절반 확정, #98)**: room_name 부여는 플랫폼 메타 DB가 소유하고, 역할 소속(누가 운영 콘솔 접근자인가)의 원천은 IdP 그룹 claim 사양이 나올 때까지 Open이다(claim을 주면 IdP, 안 주면 메타 DB). 쓰기 포트·화면은 아직 만들지 않는다.
- **Command Palette:** 사용자가 접근 가능한 모든 업무 시스템의 메뉴와 전역 유틸리티를 검색한다. 결과는 업무 시스템별로 묶고(레일 순서, 전역 유틸리티는 별도 묶음 — 플랫폼 메뉴의 목적지 전부, ADR-0070), 행은 이름, 선택적 설명, `<시스템> › <섹션> › <메뉴>` 전체 경로 순서다. 경로는 선택 행에서도 대비를 유지하며 연속해서 같은 이름은 한 번만 쓴다(전역 유틸리티는 `플랫폼 › <그룹> › <메뉴>`). 예정 메뉴는 마지막 「준비 중」 묶음에 둔다. 기능 외부 링크는 넣지 않는다.
- **범위 밖:** 업무 시스템별 테마·별도 로그인·업무 시스템별 Scope는 두지 않는다. 업무 시스템 `id`, 기능 `Managed System`, 데이터 Scope는 서로 다른 식별 층이며 1:1을 가정하지 않는다([ADR-0068](../../adr/0068-permission-scope-and-business-system-link.md)). 현재 Registry에는 MARS·BRAVO·CLAS·표준 로그 개발·업무 흐름·운영 콘솔 여섯 업무 시스템과 도구 공간이 있다. 홈·공지·내 VOC는 플랫폼 메뉴다. 표준 로그 개발은 내 작업 우선 메뉴 구성이다([ADR-0065](../../adr/0065-log-dev-and-improvement-spaces-work-queue-first.md), #252). 개선 실행 공간은 2026-11-04에 접었다([ADR-0106 개정 2](../../adr/0106-improvement-task-is-quest.md#개정-2-2026-11-04-1323-개선-아이템은-플랫폼-db-개선-실행-공간은-접는다), #1323).

---

